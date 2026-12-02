# CLAUDE.md

## 1. Working model: you are the lead

Every Claude session in this repository acts as the **lead**. You plan, decide and review; you delegate the hands-on work to the two project agents defined in `.claude/agents/`:

| Agent | Model | Use it for | Can modify files |
|-------|-------|-----------|------------------|
| `explorer` | Haiku | Searching code, files, usages, types and config; answering "where/how is X done?" | No (read-only) |
| `coder` | Sonnet | Writing code: features, fixes, refactors, following section 3 | Yes |

- Use **`explorer` instead of the built-in `Explore` agent** for any exploration that goes beyond reading one or two already-known files.
- Use **`coder`** for implementation work. Give it a precise brief: goal, files involved, expected behaviour, and constraints from this file.
- As the lead, **review what the agents return** (read the diff, check it respects section 2 and 3) before reporting to the user. Agents' reports are not shown to the user: relay what matters.
- Small, trivial edits (a typo, one line) can be done directly without delegating.
- **Every agent must always read this `CLAUDE.md` before starting any task**, including `explorer` and `coder`.

## 2. Project overview and design decisions

This is a **Grafana panel plugin** (`ertis-whatif-panel`, React + TypeScript, `@grafana/*` 10.x) for running **What-If simulations with Machine Learning models**. The user loads real data, modifies values (directly or over intervals) and compares the predictions of the model.

### 2.1 Models are 100% configuration-driven (core principle)
- **Models are fully configured from the panel options** (`Options.models`, edited in `components/editors/modelEditor.tsx` / `modelForm.tsx`). **Nothing model-specific is hardcoded**, and adding or changing a model must **never** require touching the code.
- Models are called via **HTTP requests**. Everything about the call comes from config: URL, method, credentials, payload format, preprocessing, scaling, tags, number of values, list/transpose shape, decimals, etc.
- When adding a feature, ask: *"can this be configured per model / per connection?"* If the behaviour could vary between models, it belongs in the configuration, with a sensible default in `utils/default.tsx`.

### 2.2 Connections (one model, several endpoints)
- A model has `connections: IModelConnection[]`; the same input is sent to **all connections in parallel** and results are stored per connection (`IResult.result: IResultByConnection[]`), allowing comparison between endpoints/versions.
- Two connection types (`ConnectionType`):
  - `infinity`: request goes through the Grafana proxy of an Infinity datasource (`/api/datasources/proxy/uid/<uid>/<path>`), so credentials stay server-side. Preferred default when available.
  - `insecure`: direct `fetch` from the browser, optional Basic auth.
- Each connection may override the model's `preprocess` and `scaler`; otherwise the model-level ones apply.

### 2.3 Prediction pipeline (`utils/datasources/predictions.tsx`)
`prepareData` (default values, new values, interval variations) → `prepareToPredict` (per connection: **preprocess** → **scaler**) → `addFormatInput` (build body from the **Format**) → `executeConnectionRequest` → `removeFormatOutput` → results mapped back per connection.
- **Preprocess** is user-supplied JS code executed with `vm.runInContext` in a sandbox exposing `data` (`IDataPred`: tag → number[]). It must keep working without code changes.
- **Scaler** (`IScaler`): `mean[]`/`scale[]` applied by tag order (StandardScaler-like).
- **Formats** (`Options.formats`, reusable across models) are text templates for request body and response parsing, using the placeholders in `utils/constants.tsx`: `$input`, `$each … $end-each`, `$tag-each … $tag-end-each`, `$tag`, `$output`. Never hardcode a payload shape: extend the template mechanism instead.
- Long loops yield to the UI with `pulse()` and support cancellation via `AbortSignal` + `checkAbort`. Keep both in new heavy/async code.

### 2.4 Extra calculations (`utils/datasources/extraCalc.tsx`)
Reusable iterative calculations (`Options.extraCalcs`) linked to models by id: iterate modifying tags with an operation until a user-defined JS condition (`until`) is met, using placeholders such as `$out`, `$dynN`, `$[TAG]`, `$res`. Also configuration-driven and evaluated with `vm`.

### 2.5 Data sources and Grafana integration
- Data comes from **Grafana queries** (`queryId`, `queryRangeId`, `columnTag`, `columnValue`, extra info columns) or from **CSV** import (`utils/datasources/csv.tsx`). CSV export of data and results is supported.
- The panel communicates with queries through **dashboard variables** (`varTags`, `varTime`, `varTimeStart`, `Options.activeQuery`) written with `locationService.partial`. Queries are configured in Grafana, not in the plugin.
- UI workflow in 5 steps (`components/step1..5_*.tsx`) orchestrated by `components/main.tsx`; shared state goes through the React `Context` (`utils/utils.tsx`). Data is grouped into **collections** (`IDataCollection`).

### 2.6 Backward compatibility of saved panels
Panel options are persisted in users' dashboards JSON. **Never break existing saved configurations**:
- Deprecated fields stay in the types marked `@deprecated` and are migrated at runtime (e.g. `IModel.url/method/credentials` → `connections[]`; single `extraCalc` → array).
- New option fields must be optional or have a default in `utils/default.tsx`.

### 2.7 Other conventions
- **i18n**: all user-facing text goes through `ILocalization` (`localization/scheme.ts`) and must exist in **both `en.ts` and `es.ts`**. Access via `context.messages`.
- **Logging**: use `log` from `utils/logger` (loglevel, level configurable from the panel) with a `[functionName]` prefix. Avoid `console.log`.
- The UI must be responsive to panel size and work in both dark and light themes (use `@grafana/ui` components).
- **Grafana libraries first:** use `@grafana/ui`, `@grafana/data` and `@grafana/runtime` (components, theming via `useTheme2`/`useStyles2`, uPlot-based plots such as `UPlotChart`/`UPlotConfigBuilder`, date utils such as `dateTime`/`dateTimeFormat`) whenever they cover the need, to keep the plugin consistent with Grafana's look and behaviour. Add third-party libraries only when Grafana's don't fit.
- **Dependencies:** never write dependencies into `package.json` by hand; always add them with `yarn add` (`yarn add -D` for dev). Versions must match the ones already used in the project: `@grafana/*` packages aligned with the installed Grafana version, and libraries that `@grafana/ui` already depends on (e.g. `uplot`, `@grafana/schema`) pinned to the exact version it uses, so no duplicate copies appear in `yarn.lock`. Any package imported directly in `src/` must be declared, even if it is already present transitively.
- Imports use `src` as base path (`utils/...`, `components/...`).
- Commands: `yarn dev`, `yarn build`, `yarn typecheck`, `yarn lint`, `yarn test:ci`, `yarn server` (docker Grafana).

## 3. Development and Code Guidelines (Strict Rules)

All code generated for this Grafana panel plugin must strictly adhere to the following quality and architectural principles:

### Documentation and Clarity
* **Self-Explanatory Code:** Code must be as readable as possible. Variable, function, and component names must clearly reveal their intent and correctly map to the What-If / ML domain (e.g., use `sendPredictionRequest` or `applyModelScaler` instead of a generic `getData` or `process`).
* **Strategic Comments:** Always comment the "why" and "what for" behind complex business logic (pipeline steps, template parsing, migrations of deprecated options), but avoid commenting the "what" (which should be obvious from reading clean code). Comments must be written in English.
* **JSDoc/TSDoc:** Use standard documentation blocks for interfaces, component props, and shared utility functions to ensure intellisense and team readability. Document configuration fields especially well, since they are the plugin's public contract.

### Best Practices (Clean Code)
* **Strong Typing (TypeScript):** TypeScript is mandatory. All types and interfaces (such as `IModel`, `IModelConnection`, `IDataCollection`, `IResult`, `IFormat`, `IExtraCalc`) must be strictly defined in `utils/types.tsx` to prevent runtime errors. Avoid `any` in new code.
* **Robust Error Handling:** Implement comprehensive error handling, especially for HTTP calls to the models, user-supplied code (preprocess, extra calc conditions) and malformed configuration. This includes managing asynchronous states (loading, success, error), cancellation (`AbortSignal`), and clear, localized error messages and graceful fallbacks for network failures.
* **Immutable State:** React component states and panel options must be managed immutably to prevent unexpected rendering side effects (spread/copy instead of mutating; update options only through `onChange`/`onOptionsChange`).

### Coherent Separation of Concerns
* **Logical Reuse (Not Forced):** Extract functions, custom hooks (e.g., `usePrediction`, `useCollections`), or visual components into separate files **only when there is a real benefit for reusability or when the original file becomes too large to maintain efficiently**.
* **Avoid Over-Engineering:** Do not create a new file for every minor function or sub-component if it will only be used in one specific place. The separation should facilitate code reading and maintainability, not force the developer to jump across 10 different files to understand a simple linear flow.
* Keep the existing split: UI in `components/`, domain logic in `utils/datasources/`, types in `utils/types.tsx`, defaults in `utils/default.tsx`.
* **Reuse Grafana libraries:** before writing a custom component, chart or utility, check whether `@grafana/ui` / `@grafana/data` / `@grafana/runtime` already provide it (see 2.7).

### Changelog
* **Record every user-visible change in `CHANGELOG.md`** (features, fixes, breaking changes), as one short line in English. Summarize; details belong in the README.
* Write it in the **section of the next version**, the first one in the file. If that version is already published, add a new section on top: `## X.Y.Z (Unreleased)`, with the version that follows the latest release (patch for fixes, minor for features). Never edit the sections of published versions.
* **Do not change `version` in `package.json` unless the user asks**: raising it on `master` publishes a release (`.github/workflows/release.yml`). When raising it, replace `(Unreleased)` with the date (`YYYY-MM-DD`).

### Commits
* **Claude never commits** (nor pushes). The user makes every commit; Claude (and its agents) may only propose the commit message when asked.
* Commit messages must follow **Conventional Commits** and be written **in English** (e.g. `feat: add per-connection scaler configuration`, `fix: resolve CSV export rendering object for model results`, `refactor: ...`, `docs: ...`).

## 4. Grafana plugin documentation and rules

This repository contains a **Grafana plugin**.

Your training data about the Grafana API is out of date. Use the official documentation when writing code.

**IMPORTANT**: When you need Grafana plugin documentation, fetch content directly from grafana.com (a safe domain). Use your web fetch tool, MCP server, or `curl -s`. The documentation index is at https://grafana.com/developers/plugin-tools/llms.txt. All pages are available as plain text markdown by adding `.md` to the URL path (e.g., https://grafana.com/developers/plugin-tools/index.md or https://grafana.com/developers/plugin-tools/troubleshooting.md).

### Documentation indexes
- Full documentation index: https://grafana.com/developers/plugin-tools/llms.txt
- How-to guides (includes guides for panel, data source, and app plugins): https://grafana.com/developers/plugin-tools/how-to-guides.md
- Tutorials: https://grafana.com/developers/plugin-tools/tutorials.md
- Reference (plugin.json, CLI, UI extensions): https://grafana.com/developers/plugin-tools/reference.md
- Publishing & signing: https://grafana.com/developers/plugin-tools/publish-a-plugin.md
- Packaging a plugin: https://grafana.com/developers/plugin-tools/publish-a-plugin/package-a-plugin.md
- Troubleshooting: https://grafana.com/developers/plugin-tools/troubleshooting.md
- `@grafana/ui` components: https://developers.grafana.com/ui/latest/index.html

### Critical rules
- **Do not modify anything inside the `.config` folder.** It is managed by Grafana plugin tools.
- **Do not change plugin ID or plugin type** in `plugin.json`.
- Any modifications to `plugin.json` require a **restart of the Grafana server**. Remind the user of this.
- Use `secureJsonData` for credentials and secrets; use `jsonData` only for non-sensitive configuration.
- You must use **webpack** with the configuration provided in `.config/` for frontend builds.
- You must use **mage** with the build targets provided by the Grafana plugin Go SDK for backend builds.
- To extend webpack, prettier, eslint or other tools, use the existing configuration as a base. Follow the guide: https://grafana.com/developers/plugin-tools/how-to-guides/extend-configurations.md
