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
- 2027-01-02 · add_page 的文案合同对搜索词密度是硬门槛：/transparent-png/ 两次被拒，因主词 "transparent background png" 在约2000词正文里只出现1次，要求 7–20 次（1–3%，每句最多一次）。写用法页时主词要分散在 H2 标题、实例步骤和 FAQ 答案里，同时自然带上同义短语，不能堆砌。类似地 /replace-background/ 曾因正文词数不足被拒。 — why: 避免后续 add_page 重蹈两次被拒、浪费重试预算 (from dijiang:turn_656e4e3e71cc47b588f1)
- 2026-12-31 · tool_specs 里的图片/音频夹具必须写在 acceptance 用例的顶层 "files": {"<输入 id>": {name, mimeType, base64}}，不能放进 given.files；given 只接受非文件输入 id，写错会被判成文件输入不存在。 — why: AI Image Combiner 的 combine-two-images 因此被校验器丢弃了四次，改到用例级 files 后立即通过。 (from run_c4d7af30-faf)
