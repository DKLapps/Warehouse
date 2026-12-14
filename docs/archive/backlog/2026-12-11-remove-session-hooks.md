---
status: in-progress
type: chore
priority: 2
size: m
created: 2026-12-11
updated: 2026-12-14
branch: claude/project-thread-hf5hmz
plan: plans/2026-12-11-product-focus.md
---
# Убрать хук отчёта сессий из стандарта и проектов

Зачем: приёмника `/api/report/*` больше нет; хук в пяти репозиториях шлёт запросы в пустоту, а
правило SES-1 требует строку состояния, которую никто не читает.

Готово, когда:
- в Warehouse нет `hooks/`, правила SES-1 и SES-2 помечены отменёнными (SES-3 «следи за своим
  PR» остаётся без строки состояния) в гайдлайнах (номера не
  переиспользуются), блок `standard/agents.md` пересобран, `standard/VERSION` поднят;
- в Tenra, Dalada, Platina, DesignKit и Baja.kz нет `.claude/hooks/warehouse-report.py` и его
  строки в `.claude/settings.json`, блок правил обновлён; CI каждого зелёный.
