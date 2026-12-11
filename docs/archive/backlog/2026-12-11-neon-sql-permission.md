---
status: done
type: chore
priority: 2
size: s
created: 2026-12-11
updated: 2026-12-11
branch: claude/neon-sql-permission
pr: 39
---
# SQL в Neon без окна подтверждения

Зачем: сессии Warehouse запускают SQL в Neon часто (замеры трафика, проверки данных), а каждый запуск
ждёт подтверждения владельца.

Готово, когда:
- в `.claude/settings.json` разрешены `mcp__Neon__run_sql` и `mcp__Neon__run_sql_transaction`, хуки
  отчёта сессии на месте.

Заметки: остальные инструменты Neon по-прежнему спрашивают подтверждение.
