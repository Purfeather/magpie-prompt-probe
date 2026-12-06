# @magpie-community/page-prompt-probe

A [Magpie](https://github.com/yetone/magpie) page plugin that audits imported upstream providers for hidden **System Prompts** and **Context Injection**, combining objective token-inflation analysis, canary system-prompt override checks, and multi-strategy extraction.

See [README.zh-CN.md](README.zh-CN.md) for Chinese documentation.

## Install in Magpie

```sh
magpie plugin add ./path/to/magpie-prompt-probe
```

## Local Development

```sh
npm install
npm run check   # typecheck + build + tests
npm run dev     # standalone demo mode at http://127.0.0.1:3496
npm start       # standalone against local Magpie gateway (http://127.0.0.1:3425)
```
