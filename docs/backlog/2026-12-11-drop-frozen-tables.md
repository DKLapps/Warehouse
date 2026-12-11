---
status: blocked
type: chore
priority: 3
size: s
created: 2026-12-11
updated: 2026-12-11
plan: plans/2026-12-11-product-focus.md
needs-owner: "согласие удалить в боевой базе таблицы sessions, runs, jobs, manager_launches"
---
# Удалить замороженные таблицы диспетчерской

Зачем: после 2026-12-11-remove-dispatch сервис их не читает и не пишет; они только занимают место.

Готово, когда:
- новая миграция удаляет `sessions`, `runs`, `jobs`, `manager_launches` и их индексы;
- тесты миграций зелёные, тик на боевой базе применил миграцию.
