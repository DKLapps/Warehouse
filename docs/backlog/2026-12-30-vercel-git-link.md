---
status: blocked
type: chore
priority: 2
size: s
created: 2026-12-30
updated: 2026-12-30
needs-owner: "в Vercel у проектов warehouse и lottie-files открыть Settings → Git, нажать Disconnect и снова подключить репозиторий из DKLapps"
---
# Подключить репозитории к Vercel заново

Зачем: после переезда в `DKLapps` 2026-12-10 пуши в `main` не выкатываются, и на сайте остаются
старые правила, пока сессия не выкатит `main` руками.

Готово, когда:
- пуш в `main` создаёт рабочую выкладку сам, у `warehouse` и у `lottie-files`;
- `docs/setup.md` (шаг 1) и правило о выкладке в `CLAUDE.md` исправлены;
- лишняя переменная `REPORT_TOKEN` удалена из проекта `warehouse`, если владелец согласен.

Заметки: с Baja.kz владелец сделал так 2026-12-11, и это помогло. `REPORT_TOKEN` осталась от приёмника
отчётов сессий, убранного 2026-12-11: ни в коде, ни в `.env.example` её нет. Лежит она там же, в
Settings → Environment Variables.
