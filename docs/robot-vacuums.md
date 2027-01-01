# Robot vacuums

A robot vacuum is an ordinary on/off device of a [generic MQTT](generic-mqtt.md) integration, usually
published by a bridge to the vendor's cloud or the robot itself. On means that the
robot has an unfinished job; switching it on starts its cleaning routine and switching it off ends the
job and sends it to its dock.

```json
{
  "mode": "generic",
  "host": "mqtt.example.com",
  "port": 1883,
  "topic": "home/vacuums/{id}",
  "topic_set": "home/vacuums/{id}/set",
  "managed": "Unmanaged",
  "retain_commands": false
}
```

Two settings are essential, because a robot finishes its job by itself:

- `managed: "Unmanaged"`: with the default (`Full`), homectl would treat the finished robot as drift and
  start it again. `Partial` can also repeat a command.
- `retain_commands: false`: the broker would otherwise repeat the last command whenever the bridge
  reconnects. Bridges should ignore retained commands too.

Keep robots out of groups and scenes that are switched as a whole, such as "all lights".

## Dashboard widget

"Robot vacuums" shows the chosen devices on one tile and opens a dialog to start or stop each. Besides the
power state it reads these fields of the MQTT message, all optional:

| Field | Meaning |
| --- | --- |
| `status` | What the robot is doing, e.g. "Vacuuming" |
| `pending` | `true` while a request is being carried out |
| `reachable` | `false` when the bridge has lost the robot |
| `battery` | Percent |
| `routine` | Name of the routine that a start runs |
| `progress` | Rough percentage of the whole run, for the progress bar |
| `finish_at` | When the run should be done, in Unix milliseconds |
| `problem` | What needs attention, e.g. "Dust bag full" |
| `message` | Why the last request failed |

The bridge should base `progress` and `finish_at` on the time that whole earlier runs took. Robots report
progress per pass, so a routine that vacuums and then mops would reach 100% twice.

After a failed start the bridge must report `power: false` again; homectl skips commands that match the
state it already knows.
