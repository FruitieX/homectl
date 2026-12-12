//! Gzip for JSON API responses.
//!
//! Wall displays poll the dashboard feeds every minute over Wi-Fi; uncompressed,
//! sensor history and forecasts are hundreds of kilobytes each and stall on a
//! weak link. warp's own compression filter ignores `Accept-Encoding`, so this
//! one negotiates: only clients that accept gzip get it, and only for JSON
//! bodies large enough to benefit.

use std::io::Write;

use flate2::{write::GzEncoder, Compression};
use http_body_util::BodyExt;
use warp::{
    filters::BoxedFilter,
    http::{
        header::{ACCEPT_ENCODING, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_TYPE, VARY},
        HeaderValue, StatusCode,
    },
    reply::Response,
    Filter,
};

/// Bodies smaller than this are sent as is: gzip would barely shrink them.
const MIN_SIZE: usize = 1024;

/// Wraps `routes` so JSON responses are gzipped for clients that accept it.
pub fn gzip_json(routes: BoxedFilter<(Response,)>) -> BoxedFilter<(Response,)> {
    warp::header::optional::<String>(ACCEPT_ENCODING.as_str())
        .and(routes)
        .and_then(|accept: Option<String>, response: Response| async move {
            Ok::<_, warp::Rejection>(if accepts_gzip(accept.as_deref()) {
                compress(response).await
            } else {
                response
            })
        })
        .boxed()
}

/// Whether an `Accept-Encoding` value allows gzip (`gzip` or `*`, not `q=0`).
fn accepts_gzip(header: Option<&str>) -> bool {
    header.is_some_and(|header| {
        header.split(',').any(|item| {
            let mut parts = item.split(';').map(str::trim);
            let coding = parts.next().unwrap_or_default();
            let rejected = parts.any(|param| {
                param
                    .strip_prefix("q=")
                    .and_then(|q| q.parse::<f32>().ok())
                    .is_some_and(|q| q <= 0.0)
            });
            (coding.eq_ignore_ascii_case("gzip") || coding == "*") && !rejected
        })
    })
}

fn is_json(response: &Response) -> bool {
    response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("application/json"))
}

async fn compress(response: Response) -> Response {
    if response.status() != StatusCode::OK
        || !is_json(&response)
        || response.headers().contains_key(CONTENT_ENCODING)
    {
        return response;
    }
    let (mut head, body) = response.into_parts();
    let bytes = match body.collect().await {
        Ok(collected) => collected.to_bytes(),
        Err(err) => {
            log::error!("Could not read a response body to compress it: {err}");
            let mut response = Response::new(Vec::<u8>::new().into());
            *response.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
            return response;
        }
    };
    head.headers
        .append(VARY, HeaderValue::from_static("accept-encoding"));
    if bytes.len() < MIN_SIZE {
        return Response::from_parts(head, bytes.into());
    }
    let mut encoder = GzEncoder::new(Vec::with_capacity(bytes.len() / 8), Compression::fast());
    let gzipped = encoder.write_all(&bytes).and_then(|()| encoder.finish());
    match gzipped {
        Ok(gzipped) => {
            head.headers
                .insert(CONTENT_ENCODING, HeaderValue::from_static("gzip"));
            head.headers.remove(CONTENT_LENGTH);
            Response::from_parts(head, gzipped.into())
        }
        Err(err) => {
            log::error!("Could not gzip a response: {err}");
            Response::from_parts(head, bytes.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use flate2::read::GzDecoder;
    use serde_json::json;
    use warp::{Filter, Reply};

    use super::*;

    fn routes() -> BoxedFilter<(Response,)> {
        let large = warp::path("large").map(|| {
            let rows: Vec<_> = (0..200).map(|i| json!({ "id": i, "value": 1.5 })).collect();
            warp::reply::json(&rows).into_response()
        });
        let small = warp::path("small").map(|| warp::reply::json(&json!({})).into_response());
        let text = warp::path("text").map(|| "x".repeat(4096).into_response());
        gzip_json(large.or(small).unify().or(text).unify().boxed())
    }

    #[test]
    fn parses_accept_encoding() {
        assert!(accepts_gzip(Some("gzip, deflate, br, zstd")));
        assert!(accepts_gzip(Some("br;q=1.0, gzip;q=0.8")));
        assert!(accepts_gzip(Some("*")));
        assert!(!accepts_gzip(Some("gzip;q=0")));
        assert!(!accepts_gzip(Some("br, identity")));
        assert!(!accepts_gzip(None));
    }

    #[tokio::test]
    async fn gzips_large_json_for_clients_that_accept_it() {
        let response = warp::test::request()
            .path("/large")
            .header("accept-encoding", "gzip, br")
            .reply(&routes())
            .await;
        assert_eq!(response.headers()[CONTENT_ENCODING], "gzip");
        assert_eq!(response.headers()[VARY], "accept-encoding");
        let mut body = String::new();
        GzDecoder::new(response.body().as_ref())
            .read_to_string(&mut body)
            .unwrap();
        let rows: Vec<serde_json::Value> = serde_json::from_str(&body).unwrap();
        assert_eq!(rows.len(), 200);
        assert!(response.body().len() < body.len() / 4);
    }

    #[tokio::test]
    async fn leaves_other_responses_alone() {
        let plain = warp::test::request().path("/large").reply(&routes()).await;
        assert!(plain.headers().get(CONTENT_ENCODING).is_none());
        assert!(serde_json::from_slice::<serde_json::Value>(plain.body()).is_ok());

        for path in ["/small", "/text"] {
            let response = warp::test::request()
                .path(path)
                .header("accept-encoding", "gzip")
                .reply(&routes())
                .await;
            assert!(response.headers().get(CONTENT_ENCODING).is_none(), "{path}");
        }
    }
}
