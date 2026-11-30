# @portfolio/tools

The tool implementations, and the model-facing instructions that go with them.
The package is provider-agnostic: it returns plain specs and outcomes, and the
agent loop maps them to whatever the model provider expects.

## Anatomy

A tool is defined as a `ToolModule` (see `src/types.ts`):

- `definition` — `name`, `description`, `uiLabel`, `inputSchema`, plus the two
  fields that make a tool self-contained:
  - `guidance` — the rules the model reads under `## Tools` in the system
    prompt. It is a string, or a function of the names registered alongside the
    tool when the rules have to adapt (for example, `ask_user` mentions the
    urgent-contact confirmation only when that tool exists).
  - `order` — where its section appears in the prompt.
- `create(context)` — builds the callable `RegisteredTool` for one turn.
  `context` carries only `sessionId` and `clientKey`; the deployment decides
  which tools exist.

Guidance strings end with a blank line (`\n\n`) because the prompt builder
concatenates them in `order` and expects the final text to be identical to the
hand-written prompt it replaced.

## Adding a tool

1. Add a module in `src/` that exports `createXModule(...): ToolModule`.
   Use an existing module as the template: the definition is a constant, and
   `create` adds `execute`.
2. Add export to `src/index.ts` (the barrel).
3. Add one entry to the roster in `apps/api/src/tools.ts`, inside whatever
   availability condition the tool needs (an artifact loaded, a secret set).
4. Add a test next to the module.

That is the whole change. The system prompt section, the provider-facing spec,
and the chat activity label are all derived from the same definition, so there
is nothing else to keep in sync and no way to advertise a tool that is not
registered.

## Removing a tool

Remove its roster entry and its module. If the roster entry is the only
reference, the prompt section disappears with it.

## Data-backed tools

A tool that reads a corpus (for example `list_projects` over
`knowledge/portfolio.json`) loads and validates its artifact at startup. A
missing or malformed artifact must leave the tool out of the roster rather than
fail the process; see `loadArtifact` in `apps/api/src/artifacts.ts`. The schema
lives with the tool so the sync script and the tool validate the same shape.
