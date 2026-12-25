# What a call costs

Every number in dollars comes from `src/shared/price.ts`. The rules were read on the providers' own pages on 25 December 2026 ([Anthropic](https://platform.claude.com/docs/en/about-claude/pricing), [OpenAI](https://developers.openai.com/api/docs/pricing), [Google](https://ai.google.dev/gemini-api/docs/pricing), [OpenRouter](https://openrouter.ai/docs/cookbook/administration/usage-accounting)). They were tested against answers written by hand after those pages, not against a bill.

- **Prices** come from OpenRouter's public list, or from you. A price you set counts for prompts of any length.
- **Long prompts**: over a model's threshold, the higher prices count for the whole request, its answer too. Cached tokens count towards the length.
- **Cache**: tokens read from it and written to it have prices of their own. Keeping them for an hour costs 2 times the input price at Anthropic, and for 12 hours 2.5 times at OpenAI.
- **Thinking** is paid for as output, also where a provider only shows it in the total.
- **Faster, cheaper, elsewhere**: Anthropic's fast mode (2 times) and US-only processing (1.1 times), and OpenAI's flex, fast and ultrafast tiers, as the answer reports them.
- **Web searches** that Anthropic or OpenAI run themselves: $10 for 1,000.
- **OpenRouter** says what it charged, and that is used as it is.
- **A price that isn't known** shows as "unknown", and sums say how many requests they leave out. A hard limit in dollars refuses such a model.

Not counted: code execution and file search at the provider, OpenAI's regional addresses, and discounts of your own.

## How hard is a hard limit?

Room is set aside before a request goes out, for the prompt and up to 1,000 tokens of answer, and more as the answer grows. When there is no more, the answer is stopped and says so. In the tests, 40 long answers at once stay under a limit in dollars when the provider counts tokens as we do.

It can still be passed by:

- the prompt having more tokens than we guess (four characters each, or one for Chinese, Japanese and Korean);
- thinking that a provider doesn't show while it happens. Such an answer is never allowed more than all that was left when it started, so this takes several at once;
- requests an app sends through `/v1` for a model by name. They go on as they came, with the length the app asked for, and only what is visible in them is counted on the way;
- web searches the provider runs.

## What counts once

- **Claude Code pointed at the hub**, while its logs are read too: the hub keeps the id each answer had, and the same id in a log isn't added again, whichever comes first.
- **Codex pointed at the hub**: its logs hold no such ids, so a session whose provider is called `roundhouse`, the name Settings gives it, is left out. Under another name it counts twice.
- **A task that Codex works on** has the model and price from Codex's log when the hub may read it. Otherwise, with the model left to Codex, its cost shows as unknown.

A day, week or month follows the clock of the time zone this machine is in, also when clocks change. A day on the chart is the same day a limit counts.
