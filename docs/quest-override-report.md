# Quest override report

The quest job writes `dumps/private/quest_override_report.json`. It compares manual overrides in these files with the source data for each applicable mode:

- `data/changed_quests.json`
- `data/changed_quests_game_mode.json`
- `data/missing_quests.json`

Use it to see which entries are still needed before removing them. The report does not change any published quest data. If it fails, the job logs a warning and carries on.

## Reading it

Each override has one result per applicable game mode:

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
- The job compares formatted values before applying field overrides. Objective removals and ID changes use raw conditions because the formatter already applies them. Later steps can still change them, for example a minimum level raised by a required quest.
- Status and map ID lists ignore order. Display labels are ignored on objects with identifiers.
- Overlapping changes can be `unknown`, including a mode section that masks a base section.
- `cachedSource: true` in the summary means the download failed and the job used the previous source for that mode.
- `removed_quests.json` and the needed keys are not covered.
- Before removing a quest from `changed_quests.json`, check `changed_quests_game_mode.json`. Its entries only work while the quest is in both files.

## Who can see it

The report contains private source data. Read it on the manager host under `src/tarkov-data-manager/dumps/private/` with the job account. The JSON page and scanner API only serve top-level files. The job does not upload this report. Review individual values before sharing them.
