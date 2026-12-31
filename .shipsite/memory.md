# Site memory

<!-- site-memory/1 -->

What this site's agents (the engineer, its repairs, the designer and the maker) decided and learned, so a mistake fixed once stays fixed.
Every build, repair and design run reads it first. It is your file: edit, add or delete any line, and add sections of your own.
One line per entry: `- date · what — why: reason (from where)`.
An owner decision that relays your words reads `- date · intent — owner's words: "…" — examples, not rules: … — why: …`: your words kept verbatim, the intent in one sentence, and what you named only as an example.

## Owner decisions
_(none yet)_

## Never do
_(none yet)_

## Product decisions
_(none yet)_

## Open issues
_(none yet)_

## Lessons
- 2026-12-31 · tool_specs 里的图片/音频夹具必须写在 acceptance 用例的顶层 "files": {"<输入 id>": {name, mimeType, base64}}，不能放进 given.files；given 只接受非文件输入 id，写错会被判成文件输入不存在。 — why: AI Image Combiner 的 combine-two-images 因此被校验器丢弃了四次，改到用例级 files 后立即通过。 (from run_c4d7af30-faf)
