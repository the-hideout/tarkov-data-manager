# Lightkeeper access quests

[Issue #886](https://github.com/the-hideout/tarkov-data-manager/issues/886)
covers missing quests after the access rework. The manager supplements Regular
and PvE independently. A native definition, including a hidden one, takes
precedence. Only missing IDs from the 11 To the Light quests are eligible. The
normal trader, mode, removal and prerequisite filters still apply. The general
PvE merge of SPT quests runs first and is unchanged.

Seasonal is left out. A 1.3 chain list showed these quests there, but nothing
reviewed covers Seasonal in 1.4. It keeps its own quest list, prerequisites and
Knock-Knock based `lightkeeperRequired`. To include it once there is evidence,
add it to `accessModes` in `modules/lightkeeper.mjs`.

The fallback uses [SPT 5.0x-dev quest templates for EFT 1.3.5.1](https://github.com/SP-Tushonka/server-csharp/blob/e29211caea9e0fca37bba4c7ae0faf9b56fb35a0/Libraries/SPTushonka.Server.Assets/SPT_Data/database/templates/quests.json).
The first use requires GitHub access or an existing revision-specific SPT cache.
A failed load stops the quest job if the retry also fails. The pin keeps later
SPT changes out until reviewed. To refresh it, check each quest's conditions,
objectives, translations and rewards against newer evidence before updating
`lightkeeperRevision`. Retire the fallback once native coverage is complete.

The Regular 1.2 in-game chain list corroborates membership. The start conditions
come from the templates. Current 1.4 quest lists did not cover these templates
and the PvE mapping is provisional. The [PvE report](https://github.com/tarkovtracker-org/TarkovTracker/issues/1586)
and [retired Knock-Knock](https://escapefromtarkov.fandom.com/wiki/Special:PermanentLink/365587)
support replacing that obsolete prerequisite on Getting Acquainted with The
Other Side. The [Wiki](https://escapefromtarkov.fandom.com/wiki/Special:PermanentLink/368560)
also describes asking Mechanic about Lightkeeper. The fallback supplies six
explicit loyalty gates and has no separate dialogue condition ID. SPT's quest
config also ties Trust but Verify to either of two variables. Their meaning is
unconfirmed, so they are not published.

`lightkeeperRequired` starts at Getting Acquainted and follows prerequisites
and mandatory quest completion objectives. Dangerous Ambitions must be active
to start Bite the Dust, whose completion satisfies Dangerous Ambitions. Keep
that completion objective separate from start requirements to avoid a circular
unlock. Make Amends is a recovery path and is outside the access fallback. The
override that makes Make Amends - Buyout require Knock-Knock is unchanged. SPT's
quest config suggests Getting Acquainted instead, completed or failed, together
with a Lightkeeper standing of 0 or lower. That needs its own confirmation.

From `src/tarkov-data-manager`, run `node --test test/*.test.mjs`. In staging,
check both quest outputs in Regular and PvE for all 11 IDs, the active and
complete statuses above and the six loyalty gates. Check that Kappa flags are
unchanged in every mode and that Seasonal gains no quests or flags. Getting
Acquainted should publish 32,000 XP for completion. Its separate 30,000 XP
start reward must not overwrite that field.
