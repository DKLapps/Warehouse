---
status: ready
type: chore
priority: 3
size: s
created: 2026-12-23
updated: 2026-12-23
---
# Убрать из интерфейса слова о диспетчерской и старые сроки

Зачем: диспетчерская убрана 2026-12-11, а сайт всё ещё так называется, и сроки в подсказках не те.

Готово, когда:
- страница входа (`app/login/page.tsx`) и описание сайта (`app/layout.tsx`) не говорят «Диспетчерская
  проектов»;
- «раз в полчаса» в `lib/domain/standard.ts` и `components/backlog.tsx` заменено на «раз в час»
  (`DOCS_EVERY_MIN` в `lib/api/tick.ts`);
- комментарий в `.github/workflows/ci.yml` не говорит об очереди macOS, которую сервис показывает.
