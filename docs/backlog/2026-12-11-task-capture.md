---
status: blocked
type: feature
priority: 2
size: l
created: 2026-12-11
updated: 2026-12-14
needs-owner: "дать приложению GitHub право Contents: Read and write"
plan: plans/2026-12-14-task-capture.md
branch: claude/project-thread-hf5hmz
pr: 49
---
# Записать задачу или идею с сайта и из Telegram

Зачем: мысль о проекте приходит где угодно, а записать её в бэклог можно только через сессию
Claude или руками в GitHub.

Готово, когда:
- форма на сайте и сообщение боту создают файл `docs/backlog/<дата>-<слово>.md` со статусом
  `idea` в репозитории выбранного проекта (без проекта — в Warehouse);
- бот отвечает ссылкой на файл, запись видна в «Задачах и планах» после тика.

Заметки: план — [plans/2026-12-14-task-capture.md](../plans/2026-12-14-task-capture.md).
«Сделать проектом» вынесено в 2026-12-14-idea-to-project. Заменяет 2026-11-26-ideas.
