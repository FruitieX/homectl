use crate::db::{
    actions::{db_delete_device, db_get_devices, db_update_device},
    config_queries::{DevicePositionRow, IntegrationRow},
};
use crate::types::integration::IntegrationId;
use crate::utils::cli::Cli;

use super::groups::Groups;
use super::scenes::{get_next_cycled_scene, Scenes};
use crate::types::device::{cmp_device_states, ControllableDevice, DeviceRef, ManageKind};
use crate::types::group::GroupId;
use crate::types::{
    automation_event::{DeviceMutation, EventCausation, EventId, EventOrigin, EventSequencer},
    device::{Device, DeviceData, DeviceKey, DevicesState},
    event::{Event, TxEventChannel},
    scene::{ActivateSceneDescriptor, RolloutStyle, SceneId},
};
use color_eyre::Result;
use ordered_float::OrderedFloat;
use std::collections::{BTreeMap, HashSet};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;

const DEVICE_DB_WRITE_DEBOUNCE_MS: u64 = 100;
/// Extra time after a requested transition during which reports are treated as
/// in-flight instead of as drift that needs correcting.
const DEVICE_CORRECTION_SETTLE_MARGIN_MS: i64 = 500;

type ScenarioRolloutQueue = Arc<Mutex<Vec<(u64, Event)>>>;

#[derive(Debug, PartialEq, Eq)]
struct SpatialRolloutPlan {
    immediate_device_keys: Vec<DeviceKey>,
    delayed_device_keys: Vec<(DeviceKey, u64)>,
}

pub struct ActivateSceneRequest<'a> {
    pub scene_id: &'a SceneId,
    pub device_keys: &'a Option<Vec<DeviceKey>>,
    pub group_keys: &'a Option<Vec<GroupId>>,
    pub use_scene_transition: bool,
    pub transition: &'a Option<OrderedFloat<f32>>,
    /// System-wide automation fallback used when neither an explicit
    /// transition nor scene-stored transitions apply.
    pub default_transition: Option<OrderedFloat<f32>>,
    pub rollout: &'a Option<RolloutStyle>,
    pub rollout_source_device_key: &'a Option<DeviceKey>,
    pub rollout_duration_ms: &'a Option<u64>,
    pub device_positions: &'a [DevicePositionRow],
    pub groups: &'a Groups,
    pub scenes: &'a Scenes,
}

fn compute_rollout_delay_ms(
    distance: f32,
    min_distance: f32,
    max_distance: f32,
    duration_ms: u64,
) -> u64 {
    let span = max_distance - min_distance;
    if duration_ms == 0 || span <= f32::EPSILON {
        return 0;
    }

    let normalized = ((distance - min_distance) as f64) / (span as f64);
    ((duration_ms as f64) * normalized.clamp(0.0, 1.0)).round() as u64
}

fn compute_distance(source: &DevicePositionRow, target: &DevicePositionRow) -> f32 {
    (source.x - target.x).hypot(source.y - target.y)
}

fn build_spatial_rollout_plan(
    source_device_key: &DeviceKey,
    target_device_keys: &[DeviceKey],
    positions: &BTreeMap<String, DevicePositionRow>,
    duration_ms: u64,
) -> Option<SpatialRolloutPlan> {
    let source_position = positions.get(&source_device_key.to_string())?;

    let mut immediate_device_keys = Vec::new();
    let mut positioned_targets = Vec::new();
    let mut max_distance = 0.0_f32;
    let mut min_distance = f32::INFINITY;

    for device_key in target_device_keys {
        let Some(target_position) = positions.get(&device_key.to_string()) else {
            immediate_device_keys.push(device_key.clone());
            continue;
        };

        let distance = compute_distance(source_position, target_position);
        max_distance = max_distance.max(distance);
        min_distance = min_distance.min(distance);
        positioned_targets.push((device_key.clone(), distance));
    }

    if positioned_targets.is_empty() || (max_distance - min_distance) <= f32::EPSILON {
        immediate_device_keys.extend(
            positioned_targets
                .into_iter()
                .map(|(device_key, _)| device_key),
        );
        return Some(SpatialRolloutPlan {
            immediate_device_keys,
            delayed_device_keys: Vec::new(),
        });
    }

    let mut delayed_device_keys = Vec::new();
    for (device_key, distance) in positioned_targets {
        let delay_ms = compute_rollout_delay_ms(distance, min_distance, max_distance, duration_ms);

        if delay_ms == 0 {
            immediate_device_keys.push(device_key);
        } else {
            delayed_device_keys.push((device_key, delay_ms));
        }
    }

    delayed_device_keys.sort_by(|(left_key, left_delay), (right_key, right_delay)| {
        left_delay
            .cmp(right_delay)
            .then_with(|| left_key.cmp(right_key))
    });

    Some(SpatialRolloutPlan {
        immediate_device_keys,
        delayed_device_keys,
    })
}

fn sort_devices_by_spatial_rollout_source(
    devices: &mut [Device],
    source_device_key: &DeviceKey,
    positions: &BTreeMap<String, DevicePositionRow>,
) -> bool {
    let Some(source_position) = positions.get(&source_device_key.to_string()) else {
        return false;
    };

    devices.sort_by(|left, right| {
        let left_key = left.get_device_key();
        let right_key = right.get_device_key();
        let left_distance = positions
            .get(&left_key.to_string())
            .map(|position| compute_distance(source_position, position));
        let right_distance = positions
            .get(&right_key.to_string())
            .map(|position| compute_distance(source_position, position));

        match (left_distance, right_distance) {
            (Some(left_distance), Some(right_distance)) => left_distance
                .total_cmp(&right_distance)
                .then_with(|| left_key.cmp(&right_key)),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => left_key.cmp(&right_key),
        }
    });

    true
}

#[derive(Clone)]
pub struct Devices {
    event_tx: TxEventChannel,
    state: DevicesState,
    cli: Cli,
    /// Delayed spatial-rollout events queued for fake-clock delivery by the
    /// scenario runner. `None` keeps production wall-clock scheduling.
    scenario_rollout_events: Option<ScenarioRolloutQueue>,
    pending_db_updates: Arc<Mutex<BTreeMap<DeviceKey, Device>>>,
    db_write_flush_pending: Arc<AtomicBool>,
    event_sequencer: Arc<EventSequencer>,
    /// Device mutations applied since the last actor-command flush. Collected
    /// instead of pushing an `InternalStateUpdate` back through the general
    /// event queue, so one command's changes form one coherent frame.
    pending_mutations: Vec<DeviceMutation>,
    /// Causation metadata of the command currently being handled.
    mutation_causation: EventCausation,
    /// Lazily allocated frame id for the command currently being handled.
    current_frame_id: Option<EventId>,
    /// Legacy keys that resolve to a computed source's canonical
    /// `computed/<id>` device (P11/D07). Aliases never chain, and a real
    /// device always wins over an alias with the same key.
    source_aliases: BTreeMap<DeviceKey, DeviceKey>,
}

impl Devices {
    pub fn new(event_tx: TxEventChannel, cli: &Cli) -> Self {
        Devices {
            event_tx,
            state: Default::default(),
            cli: cli.clone(),
            scenario_rollout_events: None,
            pending_db_updates: Default::default(),
            db_write_flush_pending: Arc::new(AtomicBool::new(false)),
            event_sequencer: Arc::new(EventSequencer::new()),
            pending_mutations: Vec::new(),
            mutation_causation: EventCausation::default(),
            current_frame_id: None,
            source_aliases: BTreeMap::new(),
        }
    }

    /// Create a hardware-free device runtime for deterministic scenario tests.
    /// Spatial rollout delays are queued for the fake clock instead of sleeping.
    pub fn new_simulated(event_tx: TxEventChannel, cli: &Cli) -> Self {
        let mut devices = Self::new(event_tx, cli);
        devices.scenario_rollout_events = Some(Arc::new(Mutex::new(Vec::new())));
        devices
    }

    /// Take spatial rollout events scheduled by the simulated runtime.
    pub fn take_scheduled_rollout_events(&self) -> Vec<(u64, Event)> {
        self.scenario_rollout_events
            .as_ref()
            .map(|events| {
                let mut events = events.lock().expect("scenario rollout queue poisoned");
                std::mem::take(&mut *events)
            })
            .unwrap_or_default()
    }

    /// Replace the computed-source alias map (P11/D07).
    pub fn set_source_aliases(&mut self, aliases: Vec<(DeviceKey, DeviceKey)>) {
        self.source_aliases = aliases
            .into_iter()
            .filter(|(alias, canonical)| alias != canonical)
            .collect();
    }

    /// Start collecting mutations for one actor command with the given
    /// causation. Called by the actor (and by tests) before handling an event.
    pub fn begin_command(&mut self, causation: EventCausation) {
        self.mutation_causation = causation;
        self.current_frame_id = None;
    }

    pub fn mutation_causation(&self) -> EventCausation {
        self.mutation_causation
    }

    /// Frame identity for the command currently being handled. Allocated on
    /// first use so commands that produce no effects allocate nothing.
    pub fn frame_id(&mut self) -> EventId {
        if let Some(frame_id) = self.current_frame_id {
            return frame_id;
        }

        let frame_id = self.event_sequencer.next();
        self.current_frame_id = Some(frame_id);
        frame_id
    }

    /// Drain the mutations collected since the last flush.
    pub fn take_pending_mutations(&mut self) -> Vec<DeviceMutation> {
        std::mem::take(&mut self.pending_mutations)
    }

    pub fn pending_mutation_count(&self) -> usize {
        self.pending_mutations.len()
    }

    fn schedule_db_update(&self, device: Device) {
        if self.cli.dry_run {
            debug!("(dry run) would store device: {device}");
            return;
        }

        {
            let mut pending = self
                .pending_db_updates
                .lock()
                .expect("pending_db_updates lock poisoned");
            pending.insert(device.get_device_key(), device);
        }

        if self.db_write_flush_pending.swap(true, Ordering::SeqCst) {
            return;
        }

        let pending_db_updates = Arc::clone(&self.pending_db_updates);
        let db_write_flush_pending = Arc::clone(&self.db_write_flush_pending);

        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(DEVICE_DB_WRITE_DEBOUNCE_MS)).await;

                let pending_devices = {
                    let mut pending = pending_db_updates
                        .lock()
                        .expect("pending_db_updates lock poisoned");
                    std::mem::take(&mut *pending)
                };

                for (_, device) in pending_devices {
                    if let Err(error) = db_update_device(&device).await {
                        warn!(
                            "Failed to persist device {}: {error}",
                            device.get_device_key()
                        );
                    }
                }

                let should_stop = {
                    let pending = pending_db_updates
                        .lock()
                        .expect("pending_db_updates lock poisoned");
                    if pending.is_empty() {
                        db_write_flush_pending.store(false, Ordering::SeqCst);
                        true
                    } else {
                        false
                    }
                };

                if should_stop {
                    break;
                }
            }
        });
    }

    pub fn get_state(&self) -> &DevicesState {
        &self.state
    }

    /// Remove all devices belonging to a specific integration.
    pub fn remove_devices_by_integration(
        &mut self,
        integration_id: &IntegrationId,
    ) -> Vec<DeviceKey> {
        let keys_to_remove: Vec<DeviceKey> = self
            .state
            .0
            .keys()
            .filter(|k| &k.integration_id == integration_id)
            .cloned()
            .collect();

        for key in &keys_to_remove {
            self.state.0.remove(key);
        }

        if !keys_to_remove.is_empty() {
            {
                let mut pending = self
                    .pending_db_updates
                    .lock()
                    .expect("pending_db_updates lock poisoned");
                for key in &keys_to_remove {
                    pending.remove(key);
                }
            }
            spawn_device_db_deletes(keys_to_remove.clone());
        }

        keys_to_remove
    }

    pub fn remove_device(&mut self, device_key: &DeviceKey) -> bool {
        let removed = self.state.0.remove(device_key).is_some();

        if removed {
            {
                let mut pending = self
                    .pending_db_updates
                    .lock()
                    .expect("pending_db_updates lock poisoned");
                pending.remove(device_key);
            }
            spawn_device_db_deletes(vec![device_key.clone()]);
        }

        removed
    }

    /// Restore persisted device state for integrations that are still enabled.
    ///
    /// Device rows whose integration is disabled or no longer configured are
    /// dropped instead of restored: a resurrected stale device would shadow a
    /// computed-source alias (D07) and keep feeding frozen values to scene
    /// device links.
    pub async fn refresh_db_devices(&mut self, integrations: &[IntegrationRow], _scenes: &Scenes) {
        let enabled_integrations: HashSet<IntegrationId> = integrations
            .iter()
            .filter(|row| row.enabled)
            .map(|row| IntegrationId::from(row.id.clone()))
            .collect();

        let db_devices = db_get_devices().await;

        match db_devices {
            Ok(db_devices) => {
                for (key, db_device) in db_devices {
                    if !enabled_integrations.contains(&db_device.integration_id) {
                        warn!(
                            "Dropping persisted device {key} of disabled integration {integration_id}",
                            integration_id = db_device.integration_id,
                        );
                        if let Err(error) = db_delete_device(&key).await {
                            warn!("Failed to delete stale device {key} from DB: {error}");
                        }
                        if let Err(error) =
                            crate::db::config_queries::db_delete_value_history(&key.to_string())
                                .await
                        {
                            warn!("Failed to delete value history for {key}: {error}");
                        }
                        continue;
                    }

                    debug!(
                        "Restoring device from DB: {integration_id}/{name}",
                        integration_id = db_device.integration_id,
                        name = db_device.name,
                    );

                    // Don't restore scene state at this point, because we might
                    // not have data for other devices that our scene depends on
                    // yet
                    // let scene = db_device.get_scene_id();
                    // let device = db_device.set_scene(scene.as_ref(), scenes);

                    let device = db_device;

                    self.set_state_with_origin(&device, true, true, EventOrigin::Startup);
                }
                info!("Restored devices from DB");
            }
            Err(e) => {
                error!("Failed to refresh devices from DB: {e}");
            }
        }
    }
}

/// Delete persisted rows for devices that left the runtime.
///
/// Device state is persisted for restart recovery, so removals must reach the
/// database too; otherwise a disabled integration's device comes back on the
/// next startup.
fn spawn_device_db_deletes(keys: Vec<DeviceKey>) {
    if keys.is_empty() {
        return;
    }

    tokio::spawn(async move {
        for key in keys {
            if let Err(error) = db_delete_device(&key).await {
                warn!("Failed to delete device {key} from DB: {error}");
            }
            if let Err(error) =
                crate::db::config_queries::db_delete_value_history(&key.to_string()).await
            {
                warn!("Failed to delete value history for {key}: {error}");
            }
        }
    });
}

impl Devices {
    /// Recomputes scene state for all devices and updates both internal and
    /// external state accordingly
    pub fn invalidate(
        &mut self,
        invalidated_device_key: &DeviceKey,
        invalidated_scenes: &HashSet<SceneId>,
        scenes: &Scenes,
        device_positions: &[DevicePositionRow],
        integrations: &[IntegrationRow],
    ) {
        let positions = device_positions
            .iter()
            .cloned()
            .map(|row| (row.device_key.clone(), row))
            .collect::<BTreeMap<String, DevicePositionRow>>();

        for scene_id in invalidated_scenes {
            let mut invalidated_devices: Vec<Device> = self
                .state
                .0
                .values()
                .filter(|d| d.get_scene_id().as_ref() == Some(scene_id) && !d.is_scene_paused())
                .filter(|d| {
                    !integrations.iter().any(|row| {
                        row.id == d.integration_id.to_string()
                            && (!row.enabled
                                || crate::types::integration::device_is_disabled(
                                    &row.config,
                                    &d.id.to_string(),
                                ))
                    })
                })
                .map(|d| d.set_scene(Some(scene_id), scenes, self))
                .collect();

            if !sort_devices_by_spatial_rollout_source(
                &mut invalidated_devices,
                invalidated_device_key,
                &positions,
            ) {
                trace!(
                    "Linked-state invalidation source {invalidated_device_key} has no saved floorplan position; using default invalidation order"
                );
            }

            for device in invalidated_devices {
                self.set_state(&device, false, false);
            }
        }
    }

    pub async fn discover_device(&mut self, device: &Device, scenes: &Scenes) {
        info!("Discovered device: {device}");
        let device = device.set_scene(device.get_scene_id().as_ref(), scenes, self);

        self.set_state_with_origin(&device, !device.is_managed(), false, EventOrigin::Report);
    }

    /// Handles an incoming state update for a controllable device.
    ///
    /// Depending on whether the device is managed or not, the function will
    /// either just set internal state accordingly, or try to fix possible state
    /// mismatches.
    pub async fn handle_controllable_update(
        &mut self,
        current: Device,
        incoming: &Device,
        incoming_state: &ControllableDevice,
    ) -> Result<()> {
        self.handle_controllable_update_calibrated(current, incoming, incoming_state, None)
            .await
    }

    async fn handle_controllable_update_calibrated(
        &mut self,
        current: Device,
        incoming: &Device,
        incoming_state: &ControllableDevice,
        calibration: Option<&crate::core::color_calibration::DeviceColorCalibration>,
    ) -> Result<()> {
        // If device is not managed, we set internal state and bail
        if !incoming.is_managed() {
            let mut logical = incoming.clone();
            if let (Some(calibration), DeviceData::Controllable(data)) =
                (calibration, &mut logical.data)
            {
                if let Some(color) = &data.state.color {
                    let physical = crate::core::color_calibration::calibrated_device(
                        &current,
                        Some(calibration),
                    );
                    let mut color_only = incoming_state.clone();
                    if let Some(expected) = physical.get_controllable_state() {
                        color_only.state.power = expected.power;
                        color_only.state.brightness = expected.brightness;
                        let report_is_ours =
                            expected.color.is_some() && cmp_device_states(&color_only, expected);
                        data.state.color = if report_is_ours {
                            current
                                .get_controllable_state()
                                .and_then(|state| state.color.clone())
                        } else {
                            Some(calibration.reference_for_report(color))
                        };
                        // Brightness travels the other way: a physical report is
                        // shown as the logical level that produced it. Only a
                        // report that matches what we would have sent is treated
                        // as ours; anything else is a real external change and
                        // is displayed as reported.
                        if report_is_ours {
                            if let Some(physical_brightness) = data.state.brightness {
                                data.state.brightness = Some(OrderedFloat(
                                    calibration.input_brightness(physical_brightness.0),
                                ));
                            }
                        }
                    }
                }
            }
            self.set_state_with_origin(&logical, true, false, EventOrigin::Report);

            return Ok(());
        }

        let device_key = incoming.get_device_key();

        let expected_state = current.get_controllable_state().ok_or_else(|| {
            eyre!(
                "Could not find state for controllable device {integration_id}/{name}. Maybe there is a device key ({device_key}) collision with a sensor?",
                integration_id = incoming.integration_id,
                name = incoming.name
            )
        })?;

        let physical = crate::core::color_calibration::calibrated_device(&current, calibration);
        let physical_expected = physical.get_controllable_state().unwrap_or(expected_state);
        if cmp_device_states(incoming_state, physical_expected) {
            // If states match and device is partially managed with
            // uncommitted changes, we mark the change as committed.

            if incoming_state.has_partial_uncommitted_changes() {
                let mut incoming_state = incoming_state.clone();
                incoming_state.state.color = expected_state.color.clone();
                incoming_state.managed = ManageKind::Partial {
                    prev_change_committed: true,
                };

                let mut incoming = incoming.clone();
                incoming.data = DeviceData::Controllable(incoming_state);

                self.state.0.insert(device_key, incoming.clone());
            }
        } else {
            // Device state does not match internal state. During a requested
            // transition the device reports intermediate values; correcting
            // those would restart the fade every report and flood the
            // integration queue, so only correct once the transition settled.
            let correction_in_flight = if let DeviceData::Controllable(data) = &current.data {
                let settle_ms = data
                    .state
                    .transition
                    .map(|transition| {
                        ((transition.0.max(0.0) * 1000.0) as i64)
                            .saturating_add(DEVICE_CORRECTION_SETTLE_MARGIN_MS)
                    })
                    .unwrap_or(0);
                settle_ms > 0
                    && data.requested_at_ms.is_some_and(|requested_at| {
                        let elapsed = chrono::Utc::now().timestamp_millis() - requested_at;
                        elapsed >= 0 && elapsed < settle_ms
                    })
            } else {
                false
            };

            if correction_in_flight {
                debug!(
                    "{integration_id}/{name} report arrived while a transition is in flight; deferring drift correction",
                    integration_id = incoming.integration_id,
                    name = incoming.name,
                );
            } else {
                // Maybe the device missed a state update or forgot its state?
                // We will try fixing this by emitting a SetExternalState event
                // back to the integration.
                let expected_converted =
                    physical_expected.color_to_device_preferred_mode(&incoming_state.capabilities);

                info!(
                    "{integration_id}/{name} state mismatch detected:\nwas:      {}\nexpected: {}\n",
                    incoming_state.state,
                    expected_converted,
                    integration_id = incoming.integration_id,
                    name = incoming.name,
                );

                self.event_tx
                    .send(Event::SetExternalState { device: current });
            }
        }

        // Always make sure device raw state is up to date, note that set_raw
        // bails out if there are no changes.
        self.set_raw(incoming).await?;

        Ok(())
    }

    /// Checks whether external device state matches internal (expected) state
    /// and perform various tasks if it doesn't
    pub async fn handle_external_state_update(
        &mut self,
        incoming: &Device,
        scenes: &Scenes,
    ) -> Result<()> {
        self.handle_external_state_update_calibrated(incoming, scenes, None)
            .await
    }

    pub async fn handle_external_state_update_calibrated(
        &mut self,
        incoming: &Device,
        scenes: &Scenes,
        calibration: Option<&crate::core::color_calibration::DeviceColorCalibration>,
    ) -> Result<()> {
        trace!("handle_external_state_update {incoming:?}");

        let device_key = incoming.get_device_key();

        let current = self.get_device(&device_key);

        match (&incoming.data, current) {
            // Device was seen for the first time
            (_, None) => {
                let mut logical = incoming.clone();
                if let (Some(calibration), DeviceData::Controllable(data)) =
                    (calibration, &mut logical.data)
                {
                    if let Some(color) = &data.state.color {
                        data.state.color = Some(calibration.reference_for_report(color));
                    }
                }
                self.discover_device(&logical, scenes).await;
            }

            // Metadata-only placeholder updates should never replace an
            // already-known device. Keep existing state and refresh raw data
            // only when the incoming message actually carries it.
            (_, Some(_)) if incoming.is_unknown_placeholder_sensor() => {
                if incoming.raw.is_some() {
                    self.set_raw_without_event(incoming)?;
                }
            }

            // Once we receive a real device state for a placeholder entry,
            // treat it as a first-class discovery and replace the placeholder.
            (_, Some(current)) if current.is_unknown_placeholder_sensor() => {
                let mut logical = incoming.clone();
                if let (Some(calibration), DeviceData::Controllable(data)) =
                    (calibration, &mut logical.data)
                {
                    if let Some(color) = &data.state.color {
                        data.state.color = Some(calibration.reference_for_report(color));
                    }
                }
                self.discover_device(&logical, scenes).await;
            }

            // Previously seen sensor, state is always updated
            (DeviceData::Sensor(_), _) => {
                self.set_state_with_origin(incoming, false, false, EventOrigin::Report);
            }

            // Previously seen controllable device
            (DeviceData::Controllable(ref incoming_state), Some(current)) => {
                let current = current.clone();

                self.handle_controllable_update_calibrated(
                    current,
                    incoming,
                    incoming_state,
                    calibration,
                )
                .await?;
            }
        }

        Ok(())
    }

    /// Sets internal (and possibly external) state for given device.
    ///
    /// The mutation is classified as [`EventOrigin::Derived`]; callers that
    /// know they are handling a raw report should use
    /// [`Devices::set_state_with_origin`] instead.
    pub fn set_state(&mut self, device: &Device, skip_external_update: bool, skip_db_update: bool) {
        self.set_state_with_origin(
            device,
            skip_external_update,
            skip_db_update,
            EventOrigin::Derived,
        );
    }

    /// Sets internal (and possibly external) state, recording the origin.
    pub fn set_state_with_origin(
        &mut self,
        device: &Device,
        skip_external_update: bool,
        skip_db_update: bool,
        origin: EventOrigin,
    ) {
        let device_key = device.get_device_key();

        let mut normalized = device.clone();
        if let DeviceData::Controllable(ref mut data) = normalized.data {
            if let Some(Device {
                data: DeviceData::Controllable(previous),
                ..
            }) = self.get_device(&device_key)
            {
                // Commands and discovery replays must not erase live evidence.
                if data.last_report.is_none()
                    || (data
                        .last_report
                        .as_ref()
                        .is_some_and(|report| report.retained)
                        && previous
                            .last_report
                            .as_ref()
                            .is_some_and(|report| !report.retained))
                {
                    data.last_report.clone_from(&previous.last_report);
                }
                if origin == EventOrigin::Report {
                    // Reports usually omit server-owned scene membership; retain it
                    // unless the report explicitly names a different scene. A changed
                    // association also resumes that device.
                    let reported_scene_changed = data
                        .scene_id
                        .as_ref()
                        .is_some_and(|scene_id| Some(scene_id) != previous.scene_id.as_ref());
                    if reported_scene_changed {
                        data.scene_paused = false;
                    } else {
                        data.scene_id.clone_from(&previous.scene_id);
                        data.scene_paused = previous.scene_paused;
                    }
                }
                if data.availability.is_none() {
                    data.availability.clone_from(&previous.availability);
                }
            }
            let supported = data.state.brightness.is_some()
                || data.capabilities.xy
                || data.capabilities.hs
                || data.capabilities.rgb
                || data.capabilities.ct.is_some();
            data.capabilities.brightness.get_or_insert(supported);
        }
        let device = &normalized;
        let old = self.get_device(&device_key);

        let state_eq = old
            .map(|old| {
                let metadata_eq = old.name == device.name
                    && match (&old.data, &device.data) {
                        (DeviceData::Controllable(old), DeviceData::Controllable(new)) => {
                            old.capabilities == new.capabilities
                                && old.managed == new.managed
                                && old.last_report == new.last_report
                                && old.availability == new.availability
                        }
                        _ => true,
                    };
                metadata_eq && old.is_state_eq(device)
            })
            .unwrap_or_default();

        // For sensors, we always emit the event even if state is equal.
        // This is needed for pulse mode routines that trigger on every update,
        // even when the value is the same (e.g., repeated button presses).
        // For controllable devices, we skip if state is unchanged.
        if state_eq && !device.is_sensor() {
            return;
        }

        let mut device = device.clone();

        if let DeviceData::Controllable(ref mut controllable) = device.data {
            if !skip_external_update {
                // Report metadata belongs to the server, never to command callers.
                if let Some(Device {
                    data: DeviceData::Controllable(previous),
                    ..
                }) = old
                {
                    controllable.last_report.clone_from(&previous.last_report);
                }
                controllable.requested_at_ms = Some(chrono::Utc::now().timestamp_millis());
            } else if let Some(Device {
                data: DeviceData::Controllable(previous),
                ..
            }) = old
            {
                controllable.requested_at_ms = previous.requested_at_ms;
            }
            // Make sure brightness is set when device is powered on, defaults to 100%
            if controllable.state.power {
                controllable.state.brightness =
                    Some(controllable.state.brightness.unwrap_or(OrderedFloat(1.0)));
            }
            controllable.refresh_report_match();
        }

        let old = old.cloned();
        self.state.0.insert(device_key.clone(), device.clone());

        // Collect rather than queue: the actor evaluates this mutation inside
        // the command that produced it, against this transaction's own frame.
        self.pending_mutations.push(DeviceMutation {
            event_id: self.event_sequencer.next(),
            device_key,
            before: old,
            after: device.clone(),
            origin,
        });

        if !skip_external_update && !device.is_sensor() {
            let device = device.clone();
            self.event_tx.send(Event::SetExternalState { device });
        }

        if !skip_db_update {
            self.schedule_db_update(device.clone());
        }
    }

    /// Sets only the raw part of device state. Otherwise identical to
    /// [Devices::set_state].
    ///
    /// If raw state hasn't changed, do nothing.
    pub async fn set_raw(&mut self, incoming: &Device) -> Result<()> {
        self.update_raw(incoming, true)
    }

    fn set_raw_without_event(&mut self, incoming: &Device) -> Result<()> {
        self.update_raw(incoming, false)
    }

    fn update_raw(&mut self, incoming: &Device, emit_internal_state_update: bool) -> Result<()> {
        let device = self.get_device(&incoming.get_device_key()).ok_or_else(|| {
            eyre!(
                "Could not find device {integration_id}/{name} while trying to set raw field",
                integration_id = incoming.integration_id,
                name = incoming.name
            )
        })?;

        let mut device = device.clone();
        device.raw.clone_from(&incoming.raw);
        if let (DeviceData::Controllable(current), DeviceData::Controllable(report)) =
            (&mut device.data, &incoming.data)
        {
            if report.last_report.is_some()
                && (report
                    .last_report
                    .as_ref()
                    .is_some_and(|report| !report.retained)
                    || current
                        .last_report
                        .as_ref()
                        .is_none_or(|report| report.retained))
            {
                current.last_report.clone_from(&report.last_report);
            }
            current.capabilities.clone_from(&report.capabilities);
            current.refresh_report_match();
        }

        if emit_internal_state_update {
            // Raw refreshes are part of an integration report path.
            self.set_state_with_origin(&device, true, true, EventOrigin::Report);
        } else {
            self.state.0.insert(device.get_device_key(), device);
        }

        Ok(())
    }

    pub fn get_device(&self, device_key: &DeviceKey) -> Option<&Device> {
        if let Some(device) = self.state.0.get(device_key) {
            return Some(device);
        }
        let canonical = self.source_aliases.get(device_key)?;
        self.state.0.get(canonical)
    }

    fn resolve_scene_devices(&self, request: &ActivateSceneRequest<'_>) -> Option<Vec<Device>> {
        let scene_devices_config = request.scenes.find_scene_devices_config(
            self,
            request.groups,
            &ActivateSceneDescriptor {
                scene_id: request.scene_id.clone(),
                mirror_from_group: None,
                device_keys: request.device_keys.clone(),
                group_keys: request.group_keys.clone(),
                use_scene_transition: false,
                transition: None,
            },
        )?;

        let resolved_devices = scene_devices_config
            .keys()
            .filter_map(|device_key| self.get_device(device_key))
            .map(|device| {
                let scene_device =
                    device.set_scene_and_resume(Some(request.scene_id), request.scenes, self);

                if let Some(transition) = request.transition {
                    scene_device.set_transition(Some(transition.0))
                } else if request.use_scene_transition {
                    // Scene-stored transitions are an explicit per-scene choice
                    // and win over the system-wide automation fallback.
                    scene_device
                } else if let Some(default_transition) = request.default_transition {
                    scene_device.set_transition(Some(default_transition.0))
                } else {
                    scene_device.set_transition(None)
                }
            })
            .collect();

        Some(resolved_devices)
    }

    fn apply_devices_immediately(&mut self, devices: Vec<Device>) {
        for device in devices {
            self.set_state(&device, false, false);
        }
    }

    async fn apply_devices_with_rollout(
        &mut self,
        devices: Vec<Device>,
        rollout: &Option<RolloutStyle>,
        rollout_source_device_key: &Option<DeviceKey>,
        rollout_duration_ms: &Option<u64>,
        device_positions: &[DevicePositionRow],
    ) {
        if devices.is_empty() {
            return;
        }

        if !matches!(rollout, Some(RolloutStyle::Spatial)) {
            self.apply_devices_immediately(devices);
            return;
        }

        let Some(source_device_key) = rollout_source_device_key.as_ref() else {
            warn!(
                "Spatial rollout requested without rollout_source_device_key, applying immediately"
            );
            self.apply_devices_immediately(devices);
            return;
        };

        let duration_ms = rollout_duration_ms.unwrap_or_default();
        if duration_ms == 0 {
            self.apply_devices_immediately(devices);
            return;
        }

        let mut devices_by_key = devices
            .into_iter()
            .map(|device| (device.get_device_key(), device))
            .collect::<BTreeMap<DeviceKey, Device>>();

        let positions = device_positions
            .iter()
            .cloned()
            .map(|row| (row.device_key.clone(), row))
            .collect::<BTreeMap<String, DevicePositionRow>>();

        let target_device_keys = devices_by_key.keys().cloned().collect::<Vec<_>>();
        let Some(rollout_plan) = build_spatial_rollout_plan(
            source_device_key,
            &target_device_keys,
            &positions,
            duration_ms,
        ) else {
            warn!(
                "Spatial rollout origin {source_device_key} has no saved position, applying immediately"
            );
            self.apply_devices_immediately(devices_by_key.into_values().collect());
            return;
        };

        let mut immediate_devices = Vec::new();
        for device_key in rollout_plan.immediate_device_keys {
            if let Some(device) = devices_by_key.remove(&device_key) {
                immediate_devices.push(device);
            }
        }

        let mut delayed_devices = Vec::new();
        for (device_key, delay_ms) in rollout_plan.delayed_device_keys {
            if let Some(device) = devices_by_key.remove(&device_key) {
                delayed_devices.push((delay_ms, device));
            }
        }

        self.apply_devices_immediately(immediate_devices);

        // Delayed steps are separate timed batches that keep the source/cause
        // metadata of the command that scheduled them.
        let causation = self.mutation_causation;
        for (delay_ms, device) in delayed_devices {
            let event = Event::ApplyDeviceState {
                device,
                skip_external_update: Some(false),
                skip_db_update: Some(false),
                origin: Some(EventOrigin::Derived),
                causation: Some(causation),
            };
            if let Some(events) = &self.scenario_rollout_events {
                events
                    .lock()
                    .expect("scenario rollout queue poisoned")
                    .push((delay_ms, event));
            } else {
                let event_tx = self.event_tx.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    event_tx.send(event);
                });
            }
        }
    }

    pub async fn activate_scene(&mut self, request: ActivateSceneRequest<'_>) -> Option<bool> {
        let group_keys_description = if let Some(group_keys) = request.group_keys {
            format!(
                " for groups: {}",
                group_keys
                    .iter()
                    .map(|g| g.to_string())
                    .collect::<Vec<String>>()
                    .join(", ")
            )
        } else {
            "".to_string()
        };
        let device_keys_description = if let Some(device_keys) = request.device_keys {
            format!(
                " for devices: {}",
                device_keys
                    .iter()
                    .map(|d| d.to_string())
                    .collect::<Vec<String>>()
                    .join(", ")
            )
        } else {
            "".to_string()
        };
        let rollout_description = request
            .rollout
            .as_ref()
            .map(|style| format!(" with {style:?} rollout"))
            .unwrap_or_default();
        let transition_description = match request.transition {
            Some(value) => format!(" with {:.1}s transition override", value.0),
            None if request.use_scene_transition => " using scene transitions".to_string(),
            None => " with no transition".to_string(),
        };
        info!(
            "Activating scene {scene_id}{group_keys_description}{device_keys_description}{rollout_description}{transition_description}",
            scene_id = request.scene_id,
        );

        let Some(resolved_devices) = self.resolve_scene_devices(&request) else {
            warn!(
                "Could not resolve scene {scene_id}; scene activation skipped",
                scene_id = request.scene_id,
            );
            return None;
        };

        if resolved_devices.is_empty() {
            warn!(
                "Scene {scene_id} resolved to no target devices; scene activation will not change device state",
                scene_id = request.scene_id,
            );
        }

        self.apply_devices_with_rollout(
            resolved_devices,
            request.rollout,
            request.rollout_source_device_key,
            request.rollout_duration_ms,
            request.device_positions,
        )
        .await;

        Some(true)
    }

    pub async fn dim(
        &mut self,
        _device_keys: &Option<Vec<DeviceKey>>,
        _group_keys: &Option<Vec<GroupId>>,
        step: &Option<f32>,
        scenes: &Scenes,
    ) -> Option<bool> {
        info!("Dimming devices. Step: {}", step.unwrap_or(0.1));

        let devices = self.get_state().clone();
        for device in devices.0 {
            let mut d = device.1.clone();
            d = d.dim_device(step.unwrap_or(0.1));
            d = d.set_scene(None, scenes, self);
            self.set_state(&d, false, false);
        }

        Some(true)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn cycle_scenes(
        &mut self,
        scene_descriptors: &[ActivateSceneDescriptor],
        nowrap: bool,
        groups: &Groups,
        detection_device_keys: &Option<Vec<DeviceKey>>,
        detection_group_keys: &Option<Vec<GroupId>>,
        rollout: &Option<RolloutStyle>,
        rollout_source_device_key: &Option<DeviceKey>,
        rollout_duration_ms: &Option<u64>,
        device_positions: &[DevicePositionRow],
        default_transition: Option<OrderedFloat<f32>>,
        scenes: &Scenes,
    ) -> Option<()> {
        let next_scene = {
            get_next_cycled_scene(
                scene_descriptors,
                nowrap,
                self,
                groups,
                detection_device_keys,
                detection_group_keys,
                scenes,
            )
        }?;

        self.activate_scene(ActivateSceneRequest {
            scene_id: &next_scene.scene_id,
            device_keys: &next_scene.device_keys,
            group_keys: &next_scene.group_keys,
            use_scene_transition: next_scene.use_scene_transition,
            transition: &next_scene.transition,
            default_transition,
            rollout,
            rollout_source_device_key,
            rollout_duration_ms,
            device_positions,
            groups,
            scenes,
        })
        .await;

        Some(())
    }

    pub fn get_device_by_ref<'a>(&'a self, device_ref: &DeviceRef) -> Option<&'a Device> {
        let device_key = match device_ref {
            DeviceRef::Id(id_ref) => id_ref.clone().into_device_key(),
        };

        self.get_device(&device_key)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_spatial_rollout_plan, sort_devices_by_spatial_rollout_source, SpatialRolloutPlan,
    };
    use super::{ActivateSceneRequest, Devices};
    use crate::core::{groups::Groups, scenes::Scenes};
    use crate::db::config_queries::DevicePositionRow;
    use crate::types::automation_event::EventOrigin;
    use crate::types::color::Capabilities;
    use crate::types::device::{
        ControllableDevice, ControllableState, Device, DeviceData, DeviceId, DeviceKey, DeviceRef,
        ManageKind, SensorDevice,
    };
    use crate::types::event::{mk_event_channel, RxEventChannel};
    use crate::types::group::GroupsConfig;
    use crate::types::integration::IntegrationId;
    use crate::types::scene::{
        SceneConfig, SceneDeviceConfig, SceneDeviceState, SceneDevicesSearchConfig, ScenesConfig,
    };
    use crate::utils::cli::Cli;
    use ordered_float::OrderedFloat;
    use serde_json::json;
    use std::{collections::BTreeMap, str::FromStr};

    fn device_key(id: &str) -> DeviceKey {
        DeviceKey::new(IntegrationId::from("dummy".to_string()), DeviceId::new(id))
    }

    fn test_cli() -> Cli {
        Cli {
            dry_run: true,
            port: 45289,
            database_url: None,
            config: None,
            warmup_time: None,
            command: None,
        }
    }

    fn test_devices() -> (Devices, RxEventChannel) {
        let (event_tx, event_rx) = mk_event_channel();
        (Devices::new(event_tx, &test_cli()), event_rx)
    }

    /// D07: a legacy alias resolves to the canonical computed-source device
    /// as one entity, and a real device at the alias key always wins.
    #[test]
    fn source_aliases_resolve_to_canonical_device() {
        let (mut devices, _rx) = test_devices();

        let canonical = DeviceKey::new(
            IntegrationId::from("computed".to_string()),
            DeviceId::new("circadian"),
        );
        let alias = DeviceKey::new(
            IntegrationId::from("circadian".to_string()),
            DeviceId::new("color"),
        );

        let color_state = || {
            DeviceData::Sensor(SensorDevice::Color(ControllableState {
                power: true,
                brightness: Some(OrderedFloat(0.8)),
                color: None,
                transition: None,
                colors: None,
                effect: None,
            }))
        };
        let computed = Device::new(
            canonical.integration_id.clone(),
            canonical.device_id.clone(),
            "Circadian".to_string(),
            color_state(),
            None,
        );
        devices.set_state_with_origin(&computed, true, true, EventOrigin::Derived);
        devices.set_source_aliases(vec![(alias.clone(), canonical.clone())]);

        let resolved = devices.get_device(&alias).expect("alias resolves");
        assert_eq!(resolved.get_device_key(), canonical);
        assert_eq!(
            devices
                .get_device_by_ref(&DeviceRef::new_with_id(
                    alias.integration_id.clone(),
                    alias.device_id.clone(),
                ))
                .map(Device::get_device_key),
            Some(canonical.clone())
        );

        // A real device at the alias key shadows the alias.
        let real = Device::new(
            alias.integration_id.clone(),
            alias.device_id.clone(),
            "Legacy color".to_string(),
            color_state(),
            None,
        );
        devices.set_state_with_origin(&real, true, true, EventOrigin::Derived);
        let shadowed = devices.get_device(&alias).expect("real device wins");
        assert_eq!(shadowed.get_device_key(), alias);
        assert_eq!(shadowed.name, "Legacy color");
    }

    fn create_scene_device_config(
        key: &str,
        config: SceneDeviceConfig,
    ) -> SceneDevicesSearchConfig {
        let (integration_id, device_id) = key.split_once('/').unwrap();
        let mut devices = BTreeMap::new();
        devices.insert(device_id.to_string(), config);

        let mut integrations = BTreeMap::new();
        integrations.insert(IntegrationId::from_str(integration_id).unwrap(), devices);

        SceneDevicesSearchConfig(integrations)
    }

    fn managed_controllable_device(id: &str, name: &str) -> Device {
        Device::new(
            IntegrationId::from("mqtt".to_string()),
            DeviceId::new(id),
            name.to_string(),
            DeviceData::Controllable(ControllableDevice::new(
                None,
                true,
                Some(0.5),
                None,
                None,
                Capabilities::default(),
                ManageKind::Full,
            )),
            None,
        )
    }

    #[test]
    fn reports_preserve_server_owned_scene_pause_and_association() {
        let (mut devices, _event_rx) = test_devices();
        let mut current = managed_controllable_device("lamp1", "Lamp 1");
        let scene_id = crate::types::scene::SceneId::from_str("focus").unwrap();
        let DeviceData::Controllable(data) = &mut current.data else {
            unreachable!()
        };
        data.scene_id = Some(scene_id.clone());
        data.scene_paused = true;
        devices.set_state_with_origin(&current, true, true, EventOrigin::Startup);

        let incoming = managed_controllable_device("lamp1", "Lamp 1");
        devices.set_state_with_origin(&incoming, true, true, EventOrigin::Report);

        let stored = devices.get_device(&current.get_device_key()).unwrap();
        assert_eq!(stored.get_scene_id(), Some(scene_id));
        assert!(stored.is_scene_paused());
    }

    #[tokio::test]
    async fn calibrated_reports_do_not_trigger_correction_or_overwrite_logical_color() {
        let (mut devices, mut rx) = test_devices();
        let calibration: crate::core::color_calibration::DeviceColorCalibration = serde_json::from_value(serde_json::json!({
            "device_key":"mqtt/lamp", "points":[{"reference":{"u":0.20,"v":0.47},"output":{"u":0.21,"v":0.48}}]
        })).unwrap();
        for managed in [
            ManageKind::Full,
            ManageKind::Partial {
                prev_change_committed: false,
            },
            ManageKind::Unmanaged,
        ] {
            let mut current = managed_controllable_device("lamp", "Lamp");
            if let DeviceData::Controllable(data) = &mut current.data {
                data.capabilities.hs = true;
                data.state.color = Some(crate::types::color::DeviceColor::new_from_hs(30, 0.25));
                data.managed = managed;
            }
            devices.set_state(&current, true, true);
            while rx.try_recv().is_ok() {}
            let report =
                crate::core::color_calibration::calibrated_device(&current, Some(&calibration));
            let DeviceData::Controllable(data) = &report.data else {
                unreachable!()
            };
            devices
                .handle_controllable_update_calibrated(
                    current.clone(),
                    &report,
                    data,
                    Some(&calibration),
                )
                .await
                .unwrap();
            while let Ok(event) = rx.try_recv() {
                assert!(!matches!(
                    event,
                    crate::types::event::Event::SetExternalState { .. }
                ));
            }
            assert_eq!(
                devices
                    .get_device(&current.get_device_key())
                    .unwrap()
                    .get_controllable_state()
                    .unwrap()
                    .color,
                current.get_controllable_state().unwrap().color
            );
        }
    }

    #[tokio::test]
    async fn unmanaged_reports_show_the_logical_brightness_behind_the_curve() {
        let (mut devices, mut rx) = test_devices();
        let calibration: crate::core::color_calibration::DeviceColorCalibration =
            serde_json::from_value(serde_json::json!({
                "device_key":"mqtt/lamp",
                "brightness_points":[{"logical":0.10,"output":0.042},{"logical":1.0,"output":1.0}]
            }))
            .unwrap();

        let mut current = managed_controllable_device("lamp", "Lamp");
        if let DeviceData::Controllable(data) = &mut current.data {
            data.capabilities.hs = true;
            data.capabilities.brightness = Some(true);
            data.state.power = true;
            data.state.brightness = Some(OrderedFloat(0.10));
            data.state.color = Some(crate::types::color::DeviceColor::new_from_hs(30, 0.25));
            data.managed = ManageKind::Unmanaged;
        }
        devices.set_state(&current, true, true);
        while rx.try_recv().is_ok() {}

        // A calibrated report: the light is at the physical level the curve
        // sent for the logical 10%, so the app keeps showing 10%.
        let report =
            crate::core::color_calibration::calibrated_device(&current, Some(&calibration));
        let DeviceData::Controllable(report_state) = &report.data else {
            unreachable!()
        };
        assert!(
            (report_state.state.brightness.unwrap().0 - 0.042).abs() < 1e-4,
            "the fixture must send the physical level"
        );
        devices
            .handle_controllable_update_calibrated(
                current.clone(),
                &report,
                report_state,
                Some(&calibration),
            )
            .await
            .unwrap();
        let stored = devices
            .get_device(&current.get_device_key())
            .unwrap()
            .get_controllable_state()
            .unwrap()
            .brightness
            .unwrap()
            .0;
        assert!(
            (stored - 0.10).abs() < 1e-4,
            "physical 4.2% should read as the logical 10%, got {stored}"
        );

        // A report from outside the curve is not ours: it is shown as reported.
        let mut external = current.clone();
        if let DeviceData::Controllable(data) = &mut external.data {
            data.state.brightness = Some(OrderedFloat(0.80));
        }
        let DeviceData::Controllable(external_state) = &external.data else {
            unreachable!()
        };
        devices
            .handle_controllable_update_calibrated(
                external.clone(),
                &external,
                external_state,
                Some(&calibration),
            )
            .await
            .unwrap();
        let stored = devices
            .get_device(&current.get_device_key())
            .unwrap()
            .get_controllable_state()
            .unwrap()
            .brightness
            .unwrap()
            .0;
        // Shown as reported: the stored value tracks the report rather than
        // being pushed back through the curve.
        assert!(
            (stored - 0.80).abs() < 0.05,
            "an external level must be shown as reported, got {stored}"
        );
    }

    /// A robot vacuum ends its job by itself. homectl must take that as the new
    /// state, never as drift to correct, or it would start the robot again.
    #[tokio::test]
    async fn an_unmanaged_device_that_turns_itself_off_stays_off() {
        let (mut devices, mut rx) = test_devices();
        let external_updates = |rx: &mut crate::types::event::RxEventChannel| {
            std::iter::from_fn(|| rx.try_recv().ok())
                .filter(|event| {
                    matches!(event, crate::types::event::Event::SetExternalState { .. })
                })
                .count()
        };
        let robot = |power: bool, status: &str| {
            let mut device = managed_controllable_device("robot", "Robot");
            device.raw = Some(serde_json::json!({ "power": power, "status": status }));
            if let DeviceData::Controllable(data) = &mut device.data {
                data.managed = ManageKind::Unmanaged;
                data.state.power = power;
            }
            device
        };
        devices.set_state(&robot(false, "Docked"), true, true);
        while rx.try_recv().is_ok() {}

        // Someone presses start: exactly one command.
        devices.set_state(&robot(true, "Docked"), false, true);
        assert_eq!(external_updates(&mut rx), 1);

        // The robot works, finishes and drives home; each report repeats.
        for (power, status) in [
            (true, "Vacuuming"),
            (true, "Mopping"),
            (false, "Returning to the dock"),
            (false, "Docked"),
            (false, "Docked"),
        ] {
            devices
                .handle_external_state_update(&robot(power, status), &Scenes::default())
                .await
                .unwrap();
            let stored = devices
                .get_device(&robot(power, status).get_device_key())
                .unwrap();
            assert_eq!(stored.get_controllable_state().unwrap().power, power);
            assert_eq!(stored.raw, robot(power, status).raw);
            assert_eq!(external_updates(&mut rx), 0, "sent a command at {status}");
        }

        // It can be started again afterwards.
        devices.set_state(&robot(true, "Docked"), false, true);
        assert_eq!(external_updates(&mut rx), 1);
    }

    #[tokio::test]
    async fn in_flight_transition_defers_drift_correction() {
        let (mut devices, mut rx) = test_devices();

        let mut in_flight = managed_controllable_device("lamp", "Lamp");
        if let DeviceData::Controllable(data) = &mut in_flight.data {
            data.state.brightness = Some(OrderedFloat(0.5));
            data.state.transition = Some(OrderedFloat(2.0));
            data.requested_at_ms = Some(chrono::Utc::now().timestamp_millis());
        }
        devices.set_state(&in_flight, true, true);
        while rx.try_recv().is_ok() {}

        let mut incoming = in_flight.clone();
        if let DeviceData::Controllable(data) = &mut incoming.data {
            data.state.brightness = Some(OrderedFloat(0.1));
            data.state.transition = None;
        }
        let DeviceData::Controllable(incoming_state) = &incoming.data else {
            panic!("expected controllable device");
        };
        devices
            .handle_controllable_update_calibrated(
                in_flight.clone(),
                &incoming,
                incoming_state,
                None,
            )
            .await
            .unwrap();
        while let Ok(event) = rx.try_recv() {
            assert!(
                !matches!(event, crate::types::event::Event::SetExternalState { .. }),
                "correction must be deferred while the transition is in flight"
            );
        }

        let mut settled = in_flight.clone();
        if let DeviceData::Controllable(data) = &mut settled.data {
            data.requested_at_ms = Some(chrono::Utc::now().timestamp_millis() - 10_000);
        }
        devices.set_state(&settled, true, true);
        while rx.try_recv().is_ok() {}
        devices
            .handle_controllable_update_calibrated(settled, &incoming, incoming_state, None)
            .await
            .unwrap();
        let corrected = std::iter::from_fn(|| rx.try_recv().ok())
            .any(|event| matches!(event, crate::types::event::Event::SetExternalState { .. }));
        assert!(
            corrected,
            "drift must be corrected once the transition window has elapsed"
        );
    }

    fn placeholder_sensor(id: &str, name: &str, raw: Option<serde_json::Value>) -> Device {
        Device::new(
            IntegrationId::from("mqtt".to_string()),
            DeviceId::new(id),
            name.to_string(),
            DeviceData::Sensor(SensorDevice::unknown_placeholder()),
            raw,
        )
    }

    fn boolean_sensor(id: &str, name: &str, value: bool, raw: Option<serde_json::Value>) -> Device {
        Device::new(
            IntegrationId::from("mqtt".to_string()),
            DeviceId::new(id),
            name.to_string(),
            DeviceData::Sensor(SensorDevice::Boolean { value }),
            raw,
        )
    }

    fn controllable_device(id: &str, name: &str, raw: Option<serde_json::Value>) -> Device {
        Device::new(
            IntegrationId::from("mqtt".to_string()),
            DeviceId::new(id),
            name.to_string(),
            DeviceData::Controllable(ControllableDevice::new(
                None,
                true,
                Some(0.5),
                None,
                None,
                Capabilities::default(),
                ManageKind::Unmanaged,
            )),
            raw,
        )
    }

    fn position(device_key: &DeviceKey, x: f32, y: f32) -> (String, DevicePositionRow) {
        (
            device_key.to_string(),
            DevicePositionRow {
                device_key: device_key.to_string(),
                x,
                y,
                scale: 1.0,
                rotation: 0.0,
            },
        )
    }

    #[test]
    fn spatial_rollout_plan_returns_none_when_source_has_no_position() {
        let source = device_key("source");
        let target = device_key("target");
        let positions = BTreeMap::from([position(&target, 1.0, 0.0)]);

        let plan = build_spatial_rollout_plan(&source, &[target], &positions, 600);

        assert_eq!(plan, None);
    }

    #[test]
    fn spatial_rollout_plan_scales_delays_and_keeps_unpositioned_targets_immediate() {
        let source = device_key("source");
        let near = device_key("near");
        let far = device_key("far");
        let missing = device_key("missing");
        let positions = BTreeMap::from([
            position(&source, 0.0, 0.0),
            position(&near, 1.0, 0.0),
            position(&far, 3.0, 0.0),
        ]);

        let plan = build_spatial_rollout_plan(
            &source,
            &[near.clone(), far.clone(), missing.clone()],
            &positions,
            900,
        );

        assert_eq!(
            plan,
            Some(SpatialRolloutPlan {
                immediate_device_keys: vec![missing, near],
                delayed_device_keys: vec![(far, 900)],
            })
        );
    }

    #[test]
    fn spatial_rollout_plan_treats_source_as_affected_device_when_targeted() {
        // When the source itself is one of the affected devices, the nearest
        // distance is 0, so timing matches a 0..=max_distance ramp.
        let source = device_key("source");
        let far = device_key("far");
        let positions = BTreeMap::from([position(&source, 0.0, 0.0), position(&far, 3.0, 0.0)]);

        let plan =
            build_spatial_rollout_plan(&source, &[source.clone(), far.clone()], &positions, 900);

        assert_eq!(
            plan,
            Some(SpatialRolloutPlan {
                immediate_device_keys: vec![source],
                delayed_device_keys: vec![(far, 900)],
            })
        );
    }

    #[test]
    fn spatial_rollout_plan_makes_same_position_targets_immediate() {
        let source = device_key("source");
        let target = device_key("target");
        let positions = BTreeMap::from([position(&source, 2.0, 2.0), position(&target, 2.0, 2.0)]);

        let plan =
            build_spatial_rollout_plan(&source, std::slice::from_ref(&target), &positions, 500);

        assert_eq!(
            plan,
            Some(SpatialRolloutPlan {
                immediate_device_keys: vec![target],
                delayed_device_keys: Vec::new(),
            })
        );
    }

    #[test]
    fn spatial_invalidation_order_prefers_nearest_positioned_targets() {
        let source = DeviceKey::new(
            IntegrationId::from("circadian".to_string()),
            DeviceId::new("color"),
        );
        let near = managed_controllable_device("near", "Near");
        let far = managed_controllable_device("far", "Far");
        let missing = managed_controllable_device("missing", "Missing");
        let positions = BTreeMap::from([
            position(&source, 0.0, 0.0),
            position(&near.get_device_key(), 1.0, 0.0),
            position(&far.get_device_key(), 3.0, 0.0),
        ]);
        let mut devices = vec![far, missing, near];

        assert!(sort_devices_by_spatial_rollout_source(
            &mut devices,
            &source,
            &positions,
        ));

        let ordered_keys = devices
            .iter()
            .map(|device| device.get_device_key().to_string())
            .collect::<Vec<_>>();

        assert_eq!(ordered_keys, vec!["mqtt/near", "mqtt/far", "mqtt/missing"]);
    }

    #[tokio::test]
    async fn cached_replays_preserve_live_evidence_even_when_powered_off() {
        for managed in [ManageKind::Full, ManageKind::Unmanaged] {
            let (mut devices, _events) = test_devices();
            let mut current = managed_controllable_device("cached-test", "Lamp");
            if let DeviceData::Controllable(data) = &mut current.data {
                data.managed = managed;
                data.state.power = false;
                data.availability = Some(crate::types::device::DeviceAvailability {
                    online: true,
                    observed_at_ms: 1500,
                });
                data.last_report = Some(Box::new(crate::types::device::DeviceReport {
                    state: data.state.clone(),
                    received_at_ms: 2000,
                    retained: false,
                    matches_requested: true,
                }));
            }
            devices.set_state(&current, true, true);
            let mut replay = current.clone();
            if let DeviceData::Controllable(data) = &mut replay.data {
                data.availability = None;
                let report = data.last_report.as_mut().unwrap();
                report.retained = true;
                report.received_at_ms = 3000;
            }
            devices
                .handle_external_state_update(&replay, &Scenes::default())
                .await
                .unwrap();
            let DeviceData::Controllable(data) =
                &devices.get_device(&current.get_device_key()).unwrap().data
            else {
                panic!()
            };
            assert_eq!(data.last_report.as_ref().unwrap().received_at_ms, 2000);
            assert!(!data.last_report.as_ref().unwrap().retained);
            assert_eq!(data.availability.as_ref().unwrap().observed_at_ms, 1500);
        }
    }

    #[tokio::test]
    async fn managed_reports_preserve_requested_state_and_refresh_capabilities() {
        let (mut devices, _event_rx) = test_devices();
        let current = managed_controllable_device("report-test", "Lamp");
        devices.set_state(&current, true, true);
        let mut incoming = current.clone();
        if let DeviceData::Controllable(data) = &mut incoming.data {
            data.state.brightness = Some(OrderedFloat(0.2));
            data.capabilities.ct = Some(2000..6500);
            data.last_report = Some(Box::new(crate::types::device::DeviceReport {
                state: data.state.clone(),
                received_at_ms: 1000,
                retained: false,
                matches_requested: false,
            }));
        }
        devices
            .handle_external_state_update(&incoming, &Scenes::default())
            .await
            .unwrap();
        let stored = devices.get_device(&current.get_device_key()).unwrap();
        let DeviceData::Controllable(data) = &stored.data else {
            panic!()
        };
        assert_eq!(data.state.brightness, Some(OrderedFloat(0.5)));
        assert_eq!(data.capabilities.ct, Some(2000..6500));
        assert!(!data.last_report.as_ref().unwrap().matches_requested);
        assert_eq!(
            data.last_report.as_ref().unwrap().state.brightness,
            Some(OrderedFloat(0.2))
        );

        // Identical raw payloads still refresh report timestamps and reach snapshots.
        if let DeviceData::Controllable(data) = &mut incoming.data {
            let report = data.last_report.as_mut().unwrap();
            data.state.brightness = Some(OrderedFloat(0.5));
            report.state = data.state.clone();
            report.received_at_ms = 2000;
        }
        devices
            .handle_external_state_update(&incoming, &Scenes::default())
            .await
            .unwrap();
        let stored = devices.get_device(&current.get_device_key()).unwrap();
        let DeviceData::Controllable(data) = &stored.data else {
            panic!()
        };
        assert!(data.last_report.as_ref().unwrap().matches_requested);
        assert_eq!(data.last_report.as_ref().unwrap().received_at_ms, 2000);
        let mut command = stored.clone();
        if let DeviceData::Controllable(data) = &mut command.data {
            data.state.power = false;
            data.last_report = None;
        }
        devices.set_state(&command, false, true);
        let DeviceData::Controllable(data) =
            &devices.get_device(&command.get_device_key()).unwrap().data
        else {
            panic!()
        };
        assert!(data.requested_at_ms.is_some());
        assert!(data.last_report.is_some());
        assert!(!data.last_report.as_ref().unwrap().matches_requested);
    }

    #[tokio::test]
    async fn placeholder_sensor_does_not_overwrite_known_device() {
        let (mut devices, _event_rx) = test_devices();
        let scenes = Scenes::default();
        let current = boolean_sensor("device1", "Kitchen button", true, None);
        let incoming = placeholder_sensor(
            "device1",
            "device1",
            Some(json!({ "manufacturer": "Vendor" })),
        );

        devices.set_state(&current, true, true);
        devices
            .handle_external_state_update(&incoming, &scenes)
            .await
            .unwrap();

        let stored = devices.get_device(&current.get_device_key()).unwrap();
        assert_eq!(stored.data, current.data);
        assert_eq!(stored.name, current.name);
        assert_eq!(stored.raw, incoming.raw);
    }

    #[tokio::test]
    async fn placeholder_sensor_update_does_not_emit_internal_state_update() {
        let (mut devices, _event_rx) = test_devices();
        let scenes = Scenes::default();
        let current = boolean_sensor(
            "device1",
            "Kitchen button",
            true,
            Some(json!({ "action": "single" })),
        );
        let incoming = placeholder_sensor("device1", "device1", Some(json!({ "linkquality": 87 })));

        devices.set_state(&current, true, true);
        assert_eq!(
            devices.take_pending_mutations().len(),
            1,
            "initial sensor state should collect one mutation"
        );

        devices
            .handle_external_state_update(&incoming, &scenes)
            .await
            .unwrap();

        assert_eq!(
            devices.take_pending_mutations().len(),
            0,
            "placeholder metadata update should not collect a fresh mutation"
        );

        let stored = devices.get_device(&current.get_device_key()).unwrap();
        assert_eq!(stored.data, current.data);
        assert_eq!(stored.raw, incoming.raw);
    }

    #[tokio::test]
    async fn controllable_update_replaces_placeholder_sensor() {
        let (mut devices, _event_rx) = test_devices();
        let scenes = Scenes::default();
        let placeholder = placeholder_sensor("device1", "device1", Some(json!({ "seen": 1 })));
        let incoming = controllable_device(
            "device1",
            "Kitchen light",
            Some(json!({ "power": true, "brightness": 127 })),
        );

        devices.set_state(&placeholder, true, true);
        devices
            .handle_external_state_update(&incoming, &scenes)
            .await
            .unwrap();

        let stored = devices.get_device(&incoming.get_device_key()).unwrap();
        assert_eq!(stored, &incoming);
    }

    #[test]
    fn disabled_scene_invalidation_resumes_after_reenabling() {
        use crate::db::config_queries::IntegrationRow;
        let (mut devices, mut events) = test_devices();
        let groups = Groups::new(GroupsConfig::new());
        let scene_id = crate::types::scene::SceneId::from_str("focus").unwrap();
        let mut lamp = managed_controllable_device("lamp", "Lamp");
        let key = lamp.get_device_key();
        if let DeviceData::Controllable(data) = &mut lamp.data {
            data.scene_id = Some(scene_id.clone());
        }
        devices.set_state(&lamp, true, true);
        let config = [(
            scene_id.clone(),
            SceneConfig {
                name: "Focus".into(),
                devices: Some(create_scene_device_config(
                    &key.to_string(),
                    SceneDeviceConfig::DeviceState(SceneDeviceState {
                        power: Some(true),
                        brightness: Some(OrderedFloat(0.7)),
                        color: None,
                        transition: None,
                        colors: None,
                        effect: None,
                    }),
                )),
                groups: None,
                hidden: None,
                script: None,
            },
        )]
        .into_iter()
        .collect();
        let mut scenes = Scenes::new(config);
        scenes.force_invalidate(&devices, &groups);
        while events.try_recv().is_ok() {}
        let mut integration = IntegrationRow {
            id: "mqtt".into(),
            plugin: "mqtt".into(),
            config: json!({"disabled_device_ids": ["lamp"]}),
            enabled: true,
        };
        let changed = [scene_id.clone()].into_iter().collect();
        for _ in 0..3 {
            devices.invalidate(&key, &changed, &scenes, &[], &[integration.clone()]);
        }
        assert_eq!(
            devices.get_device(&key).unwrap(),
            &lamp,
            "disabled invalidation preserves the assigned scene and last state"
        );
        assert!(
            events.try_recv().is_err(),
            "disabled invalidation queues no device work"
        );
        let mut projected = lamp.clone();
        if let DeviceData::Controllable(data) = &mut projected.data {
            data.disabled = Some(true);
        }
        assert_eq!(
            projected
                .set_scene(Some(&scene_id), &scenes, &devices)
                .get_controllable_state()
                .unwrap()
                .brightness,
            Some(OrderedFloat(0.5)),
            "a projected disabled device skips scene resolution too"
        );
        integration.config = json!({});
        devices.invalidate(&key, &changed, &scenes, &[], &[integration]);
        let enabled = devices.get_device(&key).unwrap();
        assert_eq!(enabled.get_scene_id(), Some(scene_id));
        assert_eq!(
            enabled.get_controllable_state().unwrap().brightness,
            Some(OrderedFloat(0.7)),
            "reenabling restores normal scene resolution"
        );
    }

    #[tokio::test]
    async fn activate_scene_applies_transition_override() {
        let (mut devices, _event_rx) = test_devices();
        let groups = Groups::new(GroupsConfig::new());
        let scene_id = crate::types::scene::SceneId::from_str("focus").unwrap();
        let mut target = managed_controllable_device("lamp1", "Lamp 1");
        let target_key = target.get_device_key();
        if let DeviceData::Controllable(data) = &mut target.data {
            data.scene_id = Some(scene_id.clone());
            data.scene_paused = true;
            data.state.brightness = Some(OrderedFloat(0.25));
        }

        devices.set_state(&target, true, true);

        let mut scenes_config = ScenesConfig::new();
        scenes_config.insert(
            scene_id.clone(),
            SceneConfig {
                name: "Focus".to_string(),
                devices: Some(create_scene_device_config(
                    &target_key.to_string(),
                    SceneDeviceConfig::DeviceState(SceneDeviceState {
                        power: Some(true),
                        color: None,
                        brightness: Some(OrderedFloat(0.7)),
                        transition: Some(OrderedFloat(0.2)),
                        colors: None,
                        effect: None,
                    }),
                )),
                groups: None,
                hidden: None,
                script: None,
            },
        );
        let mut scenes = Scenes::new(scenes_config);
        scenes.force_invalidate(&devices, &groups);

        devices.invalidate(
            &target_key,
            &[scene_id.clone()].into_iter().collect(),
            &scenes,
            &[],
            &[],
        );
        let stored = devices.get_device(&target_key).unwrap();
        let DeviceData::Controllable(data) = &stored.data else {
            panic!("expected controllable device");
        };
        assert!(data.scene_paused);
        assert_eq!(data.state.brightness, Some(OrderedFloat(0.25)));

        let result = devices
            .activate_scene(ActivateSceneRequest {
                scene_id: &scene_id,
                device_keys: &None,
                group_keys: &None,
                use_scene_transition: false,
                transition: &Some(OrderedFloat(1.5)),
                default_transition: None,
                rollout: &None,
                rollout_source_device_key: &None,
                rollout_duration_ms: &None,
                device_positions: &[],
                groups: &groups,
                scenes: &scenes,
            })
            .await;

        assert_eq!(result, Some(true));

        let stored = devices.get_device(&target_key).unwrap();
        let DeviceData::Controllable(data) = &stored.data else {
            panic!("expected controllable device");
        };

        assert_eq!(data.state.transition, Some(OrderedFloat(1.5)));
        assert_eq!(data.state.brightness, Some(OrderedFloat(0.7)));
        assert!(!data.scene_paused);
    }

    #[tokio::test]
    async fn activate_scene_falls_back_to_default_transition() {
        let (mut devices, _event_rx) = test_devices();
        let groups = Groups::new(GroupsConfig::new());
        let scene_id = crate::types::scene::SceneId::from_str("focus").unwrap();
        let target = managed_controllable_device("lamp1", "Lamp 1");
        let target_key = target.get_device_key();
        devices.set_state(&target, true, true);

        let mut scenes_config = ScenesConfig::new();
        scenes_config.insert(
            scene_id.clone(),
            SceneConfig {
                name: "Focus".to_string(),
                devices: Some(create_scene_device_config(
                    &target_key.to_string(),
                    SceneDeviceConfig::DeviceState(SceneDeviceState {
                        power: Some(true),
                        color: None,
                        brightness: Some(OrderedFloat(0.7)),
                        transition: None,
                        colors: None,
                        effect: None,
                    }),
                )),
                groups: None,
                hidden: None,
                script: None,
            },
        );
        let mut scenes = Scenes::new(scenes_config);
        scenes.force_invalidate(&devices, &groups);

        devices
            .activate_scene(ActivateSceneRequest {
                scene_id: &scene_id,
                device_keys: &None,
                group_keys: &None,
                use_scene_transition: false,
                transition: &None,
                default_transition: Some(OrderedFloat(1.0)),
                rollout: &None,
                rollout_source_device_key: &None,
                rollout_duration_ms: &None,
                device_positions: &[],
                groups: &groups,
                scenes: &scenes,
            })
            .await;

        let stored = devices.get_device(&target_key).unwrap();
        let DeviceData::Controllable(data) = &stored.data else {
            panic!("expected controllable device");
        };
        assert_eq!(data.state.transition, Some(OrderedFloat(1.0)));
    }

    #[tokio::test]
    async fn scene_stored_transition_wins_over_default_transition() {
        let (mut devices, _event_rx) = test_devices();
        let groups = Groups::new(GroupsConfig::new());
        let scene_id = crate::types::scene::SceneId::from_str("focus").unwrap();
        let target = managed_controllable_device("lamp1", "Lamp 1");
        let target_key = target.get_device_key();
        devices.set_state(&target, true, true);

        let mut scenes_config = ScenesConfig::new();
        scenes_config.insert(
            scene_id.clone(),
            SceneConfig {
                name: "Focus".to_string(),
                devices: Some(create_scene_device_config(
                    &target_key.to_string(),
                    SceneDeviceConfig::DeviceState(SceneDeviceState {
                        power: Some(true),
                        color: None,
                        brightness: Some(OrderedFloat(0.7)),
                        transition: Some(OrderedFloat(0.2)),
                        colors: None,
                        effect: None,
                    }),
                )),
                groups: None,
                hidden: None,
                script: None,
            },
        );
        let mut scenes = Scenes::new(scenes_config);
        scenes.force_invalidate(&devices, &groups);

        devices
            .activate_scene(ActivateSceneRequest {
                scene_id: &scene_id,
                device_keys: &None,
                group_keys: &None,
                use_scene_transition: true,
                transition: &None,
                default_transition: Some(OrderedFloat(1.0)),
                rollout: &None,
                rollout_source_device_key: &None,
                rollout_duration_ms: &None,
                device_positions: &[],
                groups: &groups,
                scenes: &scenes,
            })
            .await;

        let stored = devices.get_device(&target_key).unwrap();
        let DeviceData::Controllable(data) = &stored.data else {
            panic!("expected controllable device");
        };
        assert_eq!(data.state.transition, Some(OrderedFloat(0.2)));
    }

    #[tokio::test]
    async fn activate_scene_applies_to_unmanaged_device() {
        let (mut devices, _event_rx) = test_devices();
        let groups = Groups::new(GroupsConfig::new());
        let scene_id = crate::types::scene::SceneId::from_str("focus").unwrap();
        let target = controllable_device("lamp1", "Lamp 1", None);
        let target_key = target.get_device_key();

        devices.set_state(&target, true, true);

        let mut scenes_config = ScenesConfig::new();
        scenes_config.insert(
            scene_id.clone(),
            SceneConfig {
                name: "Focus".to_string(),
                devices: Some(create_scene_device_config(
                    &target_key.to_string(),
                    SceneDeviceConfig::DeviceState(SceneDeviceState {
                        power: Some(true),
                        color: None,
                        brightness: Some(OrderedFloat(0.7)),
                        transition: None,
                        colors: None,
                        effect: None,
                    }),
                )),
                groups: None,
                hidden: None,
                script: None,
            },
        );
        let mut scenes = Scenes::new(scenes_config);
        scenes.force_invalidate(&devices, &groups);

        let result = devices
            .activate_scene(ActivateSceneRequest {
                scene_id: &scene_id,
                device_keys: &None,
                group_keys: &None,
                use_scene_transition: false,
                transition: &None,
                default_transition: None,
                rollout: &None,
                rollout_source_device_key: &None,
                rollout_duration_ms: &None,
                device_positions: &[],
                groups: &groups,
                scenes: &scenes,
            })
            .await;

        assert_eq!(result, Some(true));

        let stored = devices.get_device(&target_key).unwrap();
        let DeviceData::Controllable(data) = &stored.data else {
            panic!("expected controllable device");
        };

        assert_eq!(data.scene_id, Some(scene_id));
        assert_eq!(data.state.brightness, Some(OrderedFloat(0.7)));
        assert_eq!(data.managed, ManageKind::Unmanaged);
    }

    #[tokio::test]
    async fn activate_scene_clears_linked_device_transition_by_default() {
        let (mut devices, _event_rx) = test_devices();
        let groups = Groups::new(GroupsConfig::new());
        let scene_id = crate::types::scene::SceneId::from_str("circadian").unwrap();
        let mut source = controllable_device("circadian", "Circadian", None);
        let target = managed_controllable_device("lamp1", "Lamp 1");
        let target_key = target.get_device_key();
        let source_key = source.get_device_key();

        if let DeviceData::Controllable(data) = &mut source.data {
            data.state.transition = Some(OrderedFloat(60.0));
            data.state.brightness = Some(OrderedFloat(0.7));
        }

        devices.set_state(&source, true, true);
        devices.set_state(&target, true, true);

        let mut scenes_config = ScenesConfig::new();
        scenes_config.insert(
            scene_id.clone(),
            SceneConfig {
                name: "Circadian".to_string(),
                devices: Some(create_scene_device_config(
                    &target_key.to_string(),
                    SceneDeviceConfig::DeviceLink(crate::types::scene::SceneDeviceLink {
                        brightness: None,
                        device_ref: (&source_key).into(),
                    }),
                )),
                groups: None,
                hidden: None,
                script: None,
            },
        );
        let mut scenes = Scenes::new(scenes_config);
        scenes.force_invalidate(&devices, &groups);

        let result = devices
            .activate_scene(ActivateSceneRequest {
                scene_id: &scene_id,
                device_keys: &None,
                group_keys: &None,
                use_scene_transition: false,
                transition: &None,
                default_transition: None,
                rollout: &None,
                rollout_source_device_key: &None,
                rollout_duration_ms: &None,
                device_positions: &[],
                groups: &groups,
                scenes: &scenes,
            })
            .await;

        assert_eq!(result, Some(true));

        let stored = devices.get_device(&target_key).unwrap();
        let DeviceData::Controllable(data) = &stored.data else {
            panic!("expected controllable device");
        };

        assert_eq!(data.state.transition, None);
        assert_eq!(data.state.brightness, Some(OrderedFloat(0.7)));
    }

    #[tokio::test]
    async fn activate_scene_can_preserve_linked_device_transition() {
        let (mut devices, _event_rx) = test_devices();
        let groups = Groups::new(GroupsConfig::new());
        let scene_id = crate::types::scene::SceneId::from_str("circadian").unwrap();
        let mut source = controllable_device("circadian", "Circadian", None);
        let target = managed_controllable_device("lamp1", "Lamp 1");
        let target_key = target.get_device_key();
        let source_key = source.get_device_key();

        if let DeviceData::Controllable(data) = &mut source.data {
            data.state.transition = Some(OrderedFloat(60.0));
            data.state.brightness = Some(OrderedFloat(0.7));
        }

        devices.set_state(&source, true, true);
        devices.set_state(&target, true, true);

        let mut scenes_config = ScenesConfig::new();
        scenes_config.insert(
            scene_id.clone(),
            SceneConfig {
                name: "Circadian".to_string(),
                devices: Some(create_scene_device_config(
                    &target_key.to_string(),
                    SceneDeviceConfig::DeviceLink(crate::types::scene::SceneDeviceLink {
                        brightness: None,
                        device_ref: (&source_key).into(),
                    }),
                )),
                groups: None,
                hidden: None,
                script: None,
            },
        );
        let mut scenes = Scenes::new(scenes_config);
        scenes.force_invalidate(&devices, &groups);

        let result = devices
            .activate_scene(ActivateSceneRequest {
                scene_id: &scene_id,
                device_keys: &None,
                group_keys: &None,
                use_scene_transition: true,
                transition: &None,
                default_transition: None,
                rollout: &None,
                rollout_source_device_key: &None,
                rollout_duration_ms: &None,
                device_positions: &[],
                groups: &groups,
                scenes: &scenes,
            })
            .await;

        assert_eq!(result, Some(true));

        let stored = devices.get_device(&target_key).unwrap();
        let DeviceData::Controllable(data) = &stored.data else {
            panic!("expected controllable device");
        };

        assert_eq!(data.state.transition, Some(OrderedFloat(60.0)));
        assert_eq!(data.state.brightness, Some(OrderedFloat(0.7)));
    }
}
