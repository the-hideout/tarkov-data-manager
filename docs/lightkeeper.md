# Lightkeeper access quests

[Issue #886](https://github.com/the-hideout/tarkov-data-manager/issues/886)
covers missing quests after the access rework. The manager supplements Regular,
PvE and Seasonal independently. A native definition, including a hidden one,
takes precedence. Only missing IDs from the 11 To the Light quests are eligible.
The normal trader, mode, removal and prerequisite filters still apply.

The fallback uses [SPT 5.0x-dev quest templates for EFT 1.3.5.1](https://github.com/SP-Tushonka/server-csharp/blob/e29211caea9e0fca37bba4c7ae0faf9b56fb35a0/Libraries/SPTushonka.Server.Assets/SPT_Data/database/templates/quests.json).
The first use requires GitHub access or an existing revision-specific SPT cache.
A failed load stops the quest job if the retry also fails. The pin keeps later
SPT changes out until reviewed. To refresh it, check each quest's conditions,
objectives, translations and rewards against newer evidence before updating
`lightkeeperRevision`. Retire the fallback once native coverage is complete.

Regular 1.2 and Seasonal 1.3 in-game chain lists corroborate membership. The
start conditions come from the templates. Current 1.4 quest lists did not cover
these templates and the PvE mapping is provisional. The [PvE report](https://github.com/tarkovtracker-org/TarkovTracker/issues/1586)
and [retired Knock-Knock](https://escapefromtarkov.fandom.com/wiki/Special:PermanentLink/365587)
support replacing that obsolete prerequisite on Getting Acquainted with The
Other Side. The [Wiki](https://escapefromtarkov.fandom.com/wiki/Special:PermanentLink/368560)
also describes asking Mechanic about Lightkeeper. The fallback supplies six
explicit loyalty gates and has no separate dialogue condition ID.

`lightkeeperRequired` starts at Getting Acquainted and follows prerequisites
and mandatory quest completion objectives. Dangerous Ambitions must be active
to start Bite the Dust, whose completion satisfies Dangerous Ambitions. Keep
that completion objective separate from start requirements to avoid a circular
unlock. Make Amends is a recovery path and is outside the access fallback.

From `src/tarkov-data-manager`, run `node --test test/*.test.mjs`. In staging,
check both quest outputs in each mode for all 11 IDs, the active and complete
statuses above, the six loyalty gates, and unchanged Kappa flags. Getting
Acquainted should publish 32,000 XP for completion. Its separate 30,000 XP
start reward must not overwrite that field.
