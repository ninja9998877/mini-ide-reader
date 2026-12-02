# SampleGame architecture

A deliberately tiny project used by MiniIDE's tests and screenshots.

- `Core/` — bootstrapping, service table, timers, pooling
- `Combat/` — health, damage maths, the one place armour is applied
- `World/` — wave spawning and weighted loot
- `UI/` — view models plus the Unity glue that draws them
- `Save/` — JSON snapshots
