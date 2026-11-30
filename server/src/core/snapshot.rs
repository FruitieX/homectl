//! Immutable, cheaply-cloneable snapshot of runtime state published by the
//! state owner after every mutation.
//!
//! Read-mostly consumers (HTTP API handlers, widget routes, websocket
//! snapshots) should prefer loading a snapshot over acquiring the
//! `AppState` `RwLock`. Fields are wrapped in `Arc` so publishing a new
//! snapshot only clones a handful of pointers.
//!
//! This is Phase 1 of the actor-model refactor: the `RwLock<AppState>`
//! still exists and is the source of truth, but readers can bypass it by
//! calling `snapshot.load()` on the `SnapshotHandle`.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, OnceLock};

use arc_swap::ArcSwap;

use crate::db::config_queries::ConfigExport;
use crate::types::automation_value::HelperRuntimeStatus;
use crate::types::device::DevicesState;
use crate::types::group::FlattenedGroupsConfig;
use crate::types::routine_status::RoutineStatuses;
use crate::types::scene::FlattenedScenesConfig;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct SnapshotChanges {
    pub runtime_config: bool,
    pub devices: bool,
    pub flattened_groups: bool,
    pub flattened_scenes: bool,
    pub routine_statuses: bool,
    pub helper_statuses: bool,
    pub timers: bool,
    pub ui_state: bool,
    pub warming_up: bool,
    pub device_health: bool,
}

impl SnapshotChanges {
    pub const fn none() -> Self {
        Self {
            runtime_config: false,
            devices: false,
            flattened_groups: false,
            flattened_scenes: false,
            routine_statuses: false,
            helper_statuses: false,
            timers: false,
            ui_state: false,
            warming_up: false,
            device_health: false,
        }
    }

    pub const fn all() -> Self {
        Self {
            runtime_config: true,
            devices: true,
            flattened_groups: true,
            flattened_scenes: true,
            routine_statuses: true,
            helper_statuses: true,
            timers: true,
            ui_state: true,
            warming_up: true,
            device_health: true,
        }
    }

    pub const fn devices() -> Self {
        Self {
            devices: true,
            ..Self::none()
        }
    }

    pub const fn ui_state() -> Self {
        Self {
            ui_state: true,
            ..Self::none()
        }
    }

    pub const fn startup_completed() -> Self {
        Self {
            flattened_groups: true,
            flattened_scenes: true,
            routine_statuses: true,
            warming_up: true,
            ..Self::none()
        }
    }

    pub const fn device_topology() -> Self {
        Self {
            devices: true,
            flattened_groups: true,
            flattened_scenes: true,
            routine_statuses: true,
            ..Self::none()
        }
    }

    pub const fn scenes() -> Self {
        Self {
            runtime_config: true,
            flattened_scenes: true,
            routine_statuses: true,
            ..Self::none()
        }
    }

    pub fn include(&mut self, other: Self) {
        self.runtime_config |= other.runtime_config;
        self.devices |= other.devices;
        self.flattened_groups |= other.flattened_groups;
        self.flattened_scenes |= other.flattened_scenes;
        self.routine_statuses |= other.routine_statuses;
        self.helper_statuses |= other.helper_statuses;
        self.timers |= other.timers;
        self.ui_state |= other.ui_state;
        self.warming_up |= other.warming_up;
        self.device_health |= other.device_health;
    }

    pub const fn is_empty(self) -> bool {
        !self.runtime_config
            && !self.devices
            && !self.flattened_groups
            && !self.flattened_scenes
            && !self.routine_statuses
            && !self.helper_statuses
            && !self.timers
            && !self.ui_state
            && !self.warming_up
            && !self.device_health
    }
}

#[derive(Clone)]
pub struct RuntimeSnapshot {
    pub device_health: Arc<crate::types::device_health::DeviceHealthSnapshot>,
    pub runtime_config: Arc<ConfigExport>,
    pub devices: Arc<DevicesState>,
    pub flattened_groups: Arc<FlattenedGroupsConfig>,
    pub flattened_scenes: Arc<FlattenedScenesConfig>,
    pub routine_statuses: Arc<RoutineStatuses>,
    pub helper_statuses: Arc<Vec<HelperRuntimeStatus>>,
    /// Live named timer jobs (P09). Lifecycle changes only; the remaining
    /// duration is a publish-time sample, not a ticking countdown.
    pub timers: Arc<Vec<crate::types::timer_status::TimerRuntimeStatus>>,
    pub ui_state: Arc<HashMap<String, serde_json::Value>>,
    pub warming_up: bool,
    /// Revision per configuration section, bumped whenever that section of
    /// `runtime_config` changes. Clients refetch the matching config queries.
    pub config_revisions: Arc<ConfigRevisions>,
}

/// Configuration sections clients can refetch independently, keyed by name.
pub type ConfigRevisions = BTreeMap<&'static str, u64>;

/// Name of every configuration section and whether it differs between two
/// configurations.
fn config_section_changes(
    previous: &ConfigExport,
    next: &ConfigExport,
) -> [(&'static str, bool); 17] {
    [
        ("core", previous.core != next.core),
        ("integrations", previous.integrations != next.integrations),
        ("groups", previous.groups != next.groups),
        ("scenes", previous.scenes != next.scenes),
        ("routines", previous.routines != next.routines),
        ("blocks", previous.blocks != next.blocks),
        (
            "scenario_suite",
            previous.scenario_suite != next.scenario_suite,
        ),
        ("helpers", previous.helpers != next.helpers),
        (
            "helper_values",
            previous.helper_values != next.helper_values,
        ),
        ("sources", previous.sources != next.sources),
        (
            "floorplans",
            previous.floorplan != next.floorplan
                || previous.floorplans != next.floorplans
                || previous.group_positions != next.group_positions,
        ),
        (
            "device_display_overrides",
            previous.device_display_overrides != next.device_display_overrides,
        ),
        (
            "device_color_calibrations",
            previous.device_color_calibrations != next.device_color_calibrations,
        ),
        (
            "color_calibration",
            previous.color_calibration_profiles != next.color_calibration_profiles
                || previous.color_calibration_assignments != next.color_calibration_assignments,
        ),
        (
            "device_sensor_configs",
            previous.device_sensor_configs != next.device_sensor_configs,
        ),
        (
            "widget_settings",
            previous.widget_settings != next.widget_settings,
        ),
        (
            "dashboard",
            previous.dashboard_layouts != next.dashboard_layouts
                || previous.dashboard_widgets != next.dashboard_widgets,
        ),
    ]
}

/// Revisions start at the server's boot time so clients that reconnect after a
/// restart see every section as changed and refetch it.
fn boot_revision() -> u64 {
    static BOOT: OnceLock<u64> = OnceLock::new();
    *BOOT.get_or_init(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_millis() as u64)
            .unwrap_or_default()
    })
}

/// Initial revisions: every section at the boot revision.
pub fn initial_config_revisions() -> Arc<ConfigRevisions> {
    Arc::new(
        CONFIG_SECTIONS
            .into_iter()
            .map(|name| (name, boot_revision()))
            .collect(),
    )
}

/// Names of the configuration sections, in `config_section_changes` order.
pub const CONFIG_SECTIONS: [&str; 17] = [
    "core",
    "integrations",
    "groups",
    "scenes",
    "routines",
    "blocks",
    "scenario_suite",
    "helpers",
    "helper_values",
    "sources",
    "floorplans",
    "device_display_overrides",
    "device_color_calibrations",
    "color_calibration",
    "device_sensor_configs",
    "widget_settings",
    "dashboard",
];

/// Bump the revision of every section that differs and return the new
/// revisions with the names of the changed sections.
pub fn bump_config_revisions(
    revisions: &ConfigRevisions,
    previous: &ConfigExport,
    next: &ConfigExport,
) -> (ConfigRevisions, Vec<&'static str>) {
    let mut bumped = revisions.clone();
    let mut changed = Vec::new();
    for (name, differs) in config_section_changes(previous, next) {
        if differs {
            *bumped.entry(name).or_insert_with(boot_revision) += 1;
            changed.push(name);
        }
    }
    (bumped, changed)
}

/// Shared handle for publishing and loading runtime snapshots.
pub type SnapshotHandle = Arc<ArcSwap<RuntimeSnapshot>>;

pub fn new_snapshot_handle(initial: RuntimeSnapshot) -> SnapshotHandle {
    Arc::new(ArcSwap::from_pointee(initial))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_compared_section_is_named() {
        let (state, _events) = crate::core::event::tests::test_state();
        let config = &state.runtime_config;
        let names: Vec<_> = config_section_changes(config, config)
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(names, CONFIG_SECTIONS);
    }
}
