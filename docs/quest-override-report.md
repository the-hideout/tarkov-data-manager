# Quest override report

The quest job writes `dumps/quest_override_report.json`. It lists every manual override in these files next to the value the source had before the override was applied:

- `data/changed_quests.json`
- `data/changed_quests_game_mode.json`
- `data/missing_quests.json`

Use it to see which entries are still needed before removing them. The report does not change any published quest data. If it fails, the job logs a warning and carries on.

## Reading it

Each override has one result per game mode:

| Result | Meaning |
| --- | --- |
| `same` | The source already has this value. |
| `different` | The source has another value, shown as `source`. |
| `missing` | The source has nothing here, so the value only comes from the override. |
| `unused` | The job did not use this override in this mode. |
| `absent` | The source does not have this quest in this mode. |
| `unknown` | It cannot be compared. `reason` says why. |

`stale` is `true` when the result is `same` or `unused` in every mode that has the quest. Those are the entries to look at first.

```json
{
    "file": "changed_quests.json",
    "path": "propertiesChanged.minPlayerLevel",
    "stale": false,
    "modes": {
        "regular": { "result": "same", "source": 12, "override": 12 },
        "pve": { "result": "different", "source": 10, "override": 12 }
    }
}
```

## Limits

- `source` is the quest data as the job received it. If several sources were merged, it is the merged value and the report cannot say which source it came from.
- Values are compared right before the overrides. Later steps can still change them, for example a minimum level raised by a required quest.
- List order and display names are ignored when an ID says the same thing.
- When two overrides in one entry change the same field, the second one is `unknown`.
- `cachedSource: true` in the summary means the download failed and the job used the previous source for that mode.
- `removed_quests.json` and the needed keys are not covered.
- Before removing a quest from `changed_quests.json`, check `changed_quests_game_mode.json`. Its entries only work while the quest is in both files.

## Who can see it

The source is private, and the job does not upload the report to the public API. These users can read files in `dumps`:

- Anyone who can log in to the data manager, on the JSON page.
- Scanner users with the `jsonDownload` flag, through the scanner API's `json` request. That endpoint is currently turned off in `index.mjs`, so this only applies if it is turned back on.

The report only holds overridden fields, without links or whole quests, so a maintainer can choose to share it.
