use super::device::{DeviceRef, SensorDevice};
use super::{group::GroupId, scene::SceneId};

use super::action::Actions;
use derive_more::{Display, From, Into};
use jsonptr::PointerBuf;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use ts_rs::TS;

#[derive(
    TS,
    Clone,
    Debug,
    Deserialize,
    Serialize,
    Eq,
    PartialEq,
    Hash,
    Ord,
    PartialOrd,
    Display,
    From,
    Into,
)]
#[ts(export)]
pub struct RoutineId(pub String);

/// Determines how a rule triggers in response to state changes.
#[derive(TS, Clone, Debug, Deserialize, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum TriggerMode {
    /// Trigger on every state update that matches, even if the value is the same.
    /// The rule only triggers if the device is the source of the current event.
    /// This is the default for sensor rules (button presses).
    #[default]
    Pulse,

    /// Trigger only when the state transitions from non-matching to matching.
    /// Unlike pulse, this won't re-trigger if the same value is sent again.
    Edge,

    /// Trigger whenever the state matches and the rule is evaluated.
    ///
    /// The v1 evaluator reports `trigger_match = true` for a level rule on
    /// every eligible internal state update, not only on a false -> true
    /// transition. As a result a matching level routine can fire again on an
    /// unrelated eligible update while its state stays matched. Automation v2
    /// replaces this with explicit `predicate_transition`/`report` triggers
    /// (see docs/adr/0002-triggers-and-temporal-behavior.md); v1 behavior is
    /// preserved until migration.
    Level,
}

#[derive(TS, Clone, Deserialize, Serialize, Debug)]
#[ts(export)]
pub struct SensorRule {
    pub state: SensorDevice,

    /// How this rule should trigger. Defaults to `pulse` for sensors.
    #[serde(default)]
    pub trigger_mode: TriggerMode,

    #[serde(flatten)]
    #[ts(skip)]
    pub device_ref: DeviceRef,
}

#[derive(TS, Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum RawRuleOperator {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    StartsWith,
    Exists,
    Truthy,
    Regex,
}

#[derive(TS, Clone, Deserialize, Serialize, Debug)]
#[ts(export)]
pub struct RawRule {
    #[ts(type = "string")]
    pub path: PointerBuf,

    pub operator: RawRuleOperator,

    pub value: Option<Value>,

    /// How this rule should trigger. Defaults to `pulse`, matching sensor rules.
    #[serde(default)]
    pub trigger_mode: TriggerMode,

    #[serde(flatten)]
    #[ts(skip)]
    pub device_ref: DeviceRef,
}

#[derive(TS, Clone, Deserialize, Serialize, Debug)]
#[ts(export)]
pub struct DeviceRule {
    pub power: Option<bool>,
    pub scene: Option<SceneId>,

    /// How this rule should trigger. Defaults to `level` for device rules.
    #[serde(default = "default_level_trigger_mode")]
    pub trigger_mode: TriggerMode,

    #[serde(flatten)]
    #[ts(skip)]
    pub device_ref: DeviceRef,
}

fn default_level_trigger_mode() -> TriggerMode {
    TriggerMode::Level
}

#[derive(TS, Clone, Deserialize, Serialize, Debug)]
#[ts(export)]
pub struct GroupRule {
    pub group_id: GroupId,
    pub power: Option<bool>,
    pub scene: Option<SceneId>,

    /// How this rule should trigger. Defaults to `level` for group rules.
    #[serde(default = "default_level_trigger_mode")]
    pub trigger_mode: TriggerMode,
}

#[derive(TS, Clone, Deserialize, Serialize, Debug)]
#[ts(export)]
pub struct AnyRule {
    #[ts(skip)]
    pub any: Rules,
}

/// A JavaScript-based rule that evaluates a script returning boolean
#[derive(TS, Clone, Deserialize, Serialize, Debug)]
#[ts(export)]
pub struct ScriptRule {
    /// JavaScript code that should return a boolean value.
    /// Has access to `devices` and `groups` global objects.
    pub script: String,
}

#[derive(TS, Clone, Deserialize, Serialize, Debug)]
#[serde(untagged)]
#[ts(export)]
pub enum Rule {
    /// Match fields on individual sensors.
    Sensor(SensorRule),

    /// Match arbitrary fields on a device's raw JSON payload.
    Raw(RawRule),

    /// Match fields on individual devices.
    Device(DeviceRule),

    /// Match fields on entire device groups.
    Group(GroupRule),

    /// Normally, all rules must match for a routine to be triggered. This
    /// special rule allows you to group multiple rules together, such that only
    /// one of the contained rules need to match.
    Any(AnyRule),

    /// Legacy evalexpr rule payload. No longer executed.
    #[ts(skip)]
    EvalExpr(String),

    /// Evaluates JavaScript script that returns boolean.
    /// The script has access to `devices` and `groups` globals.
    Script(ScriptRule),
}

pub type Rules = Vec<Rule>;

#[derive(TS, Clone, Deserialize, Debug)]
#[ts(export)]
pub struct Routine {
    pub name: String,
    #[ts(skip)]
    pub rules: Rules,
    pub actions: Actions,
}

pub type RoutinesConfig = HashMap<RoutineId, Routine>;

#[derive(TS, Clone, Deserialize, Debug, Serialize)]
#[ts(export)]
pub struct ForceTriggerRoutineDescriptor {
    pub routine_id: RoutineId,
}
