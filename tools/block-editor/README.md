# Block editor extension

Edit a canvas block through a properties sidebar instead of changing its content
directly on the page. The extension follows the block containing your caret and
shows its configured fields, variant, images, and repeating items.

![Block editor sidebar showing block fields and image controls](docs/example.png)

Changes update the live canvas, including unsaved content, and use the editor's
normal undo/redo, collaboration, and autosave. Field labels come from a block
model in the site's codebase, or from the existing block library metadata.

## Installation

Add the following URL as a sidebar extension in the `library` sheet of your
organization or site configuration:

`https://main--ew-extensions--adobe-rnd.aem.live/tools/block-editor/block-editor.html`

Library sheet:
| title | path | format | experience | icon | ref
| --- | --- | --- | --- | --- | --- |
| Block Inspector | https://main--ew-extensions--adobe-rnd.aem.live/tools/block-editor/block-editor.html | | | | |


## Block models

Add `/blocks/<block-name>/model.json` to the edited site's codebase to define a
block's form without library field metadata. The extension requests the file
from the site's code through DA's CORS-enabled preview proxy, using the SDK's
branch (default `main`), not from the extension's origin or a shared block
library. The file contains a non-empty array of models:

```json
[
  {
    "id": "hero",
    "ew": { "version": 1 },
    "fields": [
      { "component": "reference", "name": "image", "label": "Image", "ew": { "selector": "img[src]" } },
      { "component": "text", "name": "imageAlt", "label": "Alternative text", "ew": { "selector": "img[alt]" } },
      { "component": "text", "name": "title", "label": "Title", "ew": { "selector": "h1" } }
    ]
  },
  {
    "id": "hero.compact",
    "ew": { "version": 1 },
    "fields": [
      { "component": "text", "name": "title", "label": "Compact title", "ew": { "selector": "h1" } }
    ]
  }
]
```

Model IDs identify the block's EDS classes, without a leading dot:
`hero.compact` matches a `hero` block with the `compact` variant. IDs use lowercase
letters, digits and hyphen-separated words; dots separate the block name from
variant classes. IDs must be unique, and class tokens cannot repeat within an ID.
Variant class order does not matter. The model whose variant classes all match
and which has the most classes wins: `hero.compact.dark` wins over `hero.compact`
for a `hero` with both variants. A base ID such as `hero` is the fallback for
variants without a more specific model. If equally specific models match, the
base model is used; with no base model, or no matching model at all, the
library-based form is used. Both cases show a notice naming the models involved.
Each model also needs `"ew": { "version": 1 }`, the version of this format.

Each model defines its complete form; fields are not inherited from the base
model. Changing the block's variant reselects the model from the cached file.
The **Variant** picker and the block switch action work as they do without a
model.

The file uses the Universal Editor model shape. As in UE, `name` is the field's
stable id: it starts with a letter, uses letters, digits and hyphens with at most
one underscore, and is unique within the model. Settings UE does not have live in
one `ew` object. The field's content location is the CSS selector in
`ew.selector`. Selectors run within the selected **undecorated source
block**, not the preview DOM. The root's children represent content rows, whose
children represent cells. Table sources expose that same `div > div` structure;
the block header is excluded. Use `:scope` to anchor structural selectors.

The model is the complete form: only its fields appear, in model order.
Unlisted content is preserved. Supported components are `text`, `textarea`,
`number` (a text input checked as a number), `richtext`, `reference` (image
replacement only), `select` (dropdown) and `radio-group` (radio buttons). Optional
`valueType` must be `number` for `number` and `string` otherwise.

`container` and `tab` group fields for layout only; they bind no content and
take no `ew` settings. A `container` needs a `name`, a `label` and a `fields`
list, and may have a `description`. It shows as a labelled group, or as a
collapsible section, open by default, with `"collapsible": true`. A `tab` takes
a `label` and an optional `name`. The top-level fields after it, up to the next
tab, show as one collapsible section, not as tabs. Tabs cannot go inside a
container. Nested fields keep one flat namespace: names must be unique across
the whole model, and conditions name a field directly. A field belongs to its
innermost container. `classes` fields inside a container still appear with the
variant controls. Open state is remembered as described for the fields sheet's
`section` column in [Field settings](#field-settings).

`select` and `radio-group` fields need exactly one source of choices: UE
`options`, a list of `{ "name": "Label", "value": "stored" }` pairs, or
`ew.options`, the key of a list in the library's `options` sheet (see
[Dropdown options](#dropdown-options); the sheet's `type` column is ignored
because the component decides). Option values must be unique and non-empty, and
choice fields can only edit text, not alt text or link URLs. Lists are closed,
exactly as described under Dropdown options.

Fields named `classes` or `classes_<group>` edit the block's variant tokens in
its header, not content, and appear with the variant controls rather than in the
form. Use `select` for a group where one choice applies or `multiselect` for
independent switches, with inline `options`; `label` is the group name. They
take no `ew` settings. In model mode these fields replace the options sheet's
`variant:` rows; the groups otherwise behave exactly as described under
[Variant groups](#variant-groups).
A `boolean` field named `classes_<token>` is an on/off switch (see [Field settings](#field-settings))
for that one token, as in EDS: `{"component": "boolean", "name": "classes_bleed",
"label": "Full bleed", "valueType": "boolean"}` adds `bleed` to the header when
on and removes it when off. The token is the name without `classes_`, matched
case-insensitively. Only `description` (shown under the switch) and
`valueType` (which must be `boolean`) are allowed besides the required keys. In
model mode these fields replace the fields sheet's `boolean` rows.
`component`, `name`, `label` and `ew.selector` are required. Optional
`description` (help text under the control), `placeholder` and `ew.default`
(shown as "Default: …"; never written to the page) work like the field settings
sheet below; in model mode the sheet is not used. Other field settings are not
supported yet: a field that uses one is shown read-only and names the
unsupported setting, rather than ignoring it.

`condition` shows a field only while a [JsonLogic](https://jsonlogic.com) rule
is true, as in Universal Editor, and replaces the sheet's `show-when`:
`{"condition": {"==": [{"var": "plan"}, "team"]}}`. Supported operators are
`var`, `==`, `===`, `!=`, `!==`, `!`, `!!`, `and`, `or` and `in`, with
json-logic-js's meaning. `var` names another content field of the model (not a
`classes` field, and without a default). Its value is the field's current text,
trimmed, including unsaved typing. In a repeating block, `var` reads the field
in the same item (Universal Editor does not support conditions there). A hidden
field reads as empty, so its dependents usually hide too. Conditions may not
depend on each other in a loop. A field with an unsupported operator or an
unknown name is shown read-only with the reason. Hidden fields are not
validated, and their content stays on the page.

A `richtext` field edits a whole cell with the editor described under
[Rich text](#rich-text), so its `ew.selector` must select a cell, such as
`:scope > div:nth-child(2) > div` (in multi-item blocks, `:scope > div`).
`ew.marks` and `ew.styles` are lists that work like the sheet's `marks` and
`styles` columns; leaving one out allows everything. `ew.styles` names
`body`, a heading level or a style from the site's rich text configuration; an
unknown mark or style shows an error instead of the editor. The field is
read-only until the rich text editor loads. Other fields inside that
cell become read-only, because the rich text field owns it. Rich text fields do
not support `placeholder`, `required`, `validation` or `ew.severity`, and can be
optional only as a whole row (`"row"`).

A field whose `ew.selector` ends in `[href]` edits the link with the site's
link types from its [Block Editor settings file](#block-editor-settings-file),
or a plain URL when the site lists none. `ew.linkTypes` limits the offered
types to the listed names, such as `["internal", "external"]`; a link's current
type stays offered so it never changes on its own. A name the settings file does
not list is reported in the field.

Add `"kind": "video"` to `ew` on a `text` field whose selector ends in `[href]` to
edit the link as a [video](#video): a URL box and a Preview button, with no link
types or button style. It cannot be combined with `ew.linkTypes`.

A field whose `ew.selector` selects an image's `alt`, such as `img[alt]`, edits it with
an Alt text box and a Decorative checkbox; Decorative writes an empty `alt`.
An image field has no alt controls or missing-alt warning of its own, so add an
alt field when the block needs one. On an alt field, Decorative satisfies
`required`, and a `validation` rule's issues replace the missing-alt advice.

Validation uses UE's keys and the inline issues, summary and `validation`
event described under [Field settings](#field-settings). `required: true` flags
an empty field. `validation.minLength` and `maxLength` (whole numbers) limit
text length; on `number` fields, `validation.numberMin` and `numberMax` limit the
value instead. `ew.severity` (`"error"`, the default, or `"warning"`) sets the
level of the field's messages. As in the sheet, validation never blocks saving;
unlike UE, which blocks saving a field with an error. Invalid values, or a
minimum above the maximum, make the field invalid. `valueFormat`,
`validation.regExp` and `customErrorMsg` are not supported yet.

UE's `value` is deliberately not supported: Universal Editor writes it to the
content when the field loads, and these defaults must stay display-only.

`ew.optional` lets authors add and remove a field's content. `true` makes the
matched element optional: **Remove** deletes the cell's top-level element that
contains it (for a link inside a paragraph, the whole paragraph). `"row"` makes
the field's whole content row optional; it is not allowed in multi-item blocks,
and the block's last row cannot be removed. When the selector matches nothing,
the field shows "Not on this page." and an **Add** button instead of an error.
Add needs `ew.template`: the HTML to insert, exactly one element (for `"row"`, a
`div` row of `div` cells). It cannot contain scripts, styles, embeds, forms or
event handlers. Unlike the library form, a model never falls back to a library
example for new content; without `ew.template`, Add is disabled and says why.
New content goes after the nearest earlier field that is on the page, or before
the next one. In element mode it needs one of them; a new row with neither is
appended. A nonempty `ew.default` is written into a new text field. Add and
Remove are checked first: they are disabled with the reason if the template
would not match the field's selector exactly once, or if the change would alter
which content any other field edits. `ew.template` without `ew.optional` is an
invalid field.

Multi-item blocks still use the existing block library `editor` configuration
(`block=<block-name>`, `property=multi`), not a new model setting. For these blocks,
the same model fields are repeated for every content row. Selectors run within
each row, so `:scope > div` selects its cells and `img[src]` selects that item's
image. Each selector must match exactly one field within each item; an invalid
field in one item does not disable fields in other items. The existing item
previews, expand/collapse, reorder, delete and undo behavior is unchanged.
**Add item** uses the existing library template's first content row and is
disabled when no template is available. The model describes fields, not the
HTML needed to create new items. Model files do not support UE `multi` containers,
nested repeaters, or a mixture of fixed and repeated rows.

Recognized terminal suffixes on `ew.selector` select an editable property:

- `img[src]`: image replacement using the existing upload workflow.
- `img[alt]`: alternative text, including images without an existing `alt`.
- `a[href]`: link destination.
- An element selector without a suffix: the existing text field's content,
  including link text. Define link text and destination separately if both
  should appear.

Each selector must match exactly one supported source field. Invalid or
ambiguous selectors, conflicting bindings, unsupported settings and unsafe
mixed content disable only their affected fields and show diagnostics.
Selectors cannot replace structural containers or enable arbitrary HTML edits.
Existing stale-document, selection and read-only protections still apply.

Use **Refresh model** to reload changes to the file. A missing file (404), or a
file with no model for the block (see above), uses the existing library-based
form below; invalid files and fetch failures show an error rather than silently
falling back. Loading a model does not
persist defaults or change document content.

## Library metadata fallback

Blocks must be part of the site's configured **Blocks** library. The extension
matches the selected block's name and variant to a library template, then uses
that template's `fields` metadata to label the sidebar controls.

Configure each variant separately, including the version without a variant.
Field definitions belong in the **library template document**, not in each page
that uses the block. Existing page content must have a compatible structure for
those fields to be editable.

The extension reads the **Blocks** library entry from site configuration.
For legacy sites, it also checks organization configuration; site entries take
precedence. Missing configurations (404) are skipped. A forbidden organization
configuration (403) is skipped too. A site 403 or any other configuration request
error stops loading.

To use a different block library index, add a `library` parameter to the
extension URL:

`https://main--ew-extensions--adobe-rnd.aem.live/tools/block-editor/block-editor.html?library=https://main--site--org.aem.live/docs/library/blocks.json`

The parameter replaces the configured library. Use it to test a library before
you add it to the configuration.

### Duplicate templates

A library can contain the same block name and variant more than once. For
example, a group on one library page can contain a block that has its own page
elsewhere. The extension uses the first template whose fields metadata fits the
selected block. If no template fits, it uses the first template that has fields
metadata. If no template has fields metadata, it uses the first match.
For non-repeating fits involving optional rows, ties first prefer coverage of
more page rows, then the complete optional-aware template with more slots.
Other ties keep library source order.

The extension rechecks the match when the selected block's structure changes,
even if its name, variant, and position stay the same. For repeating blocks,
the first item's structure determines the match. Ordinary content edits preserve
the match unless empty image spacers change field matching. With optional
settings on a non-repeating selection, normalized two-cell key changes also
recheck the candidates. Hidden `IGNORE` fields still participate in template
compatibility checks.

### Using AI

The easiest way to create field definitions is the **Generate fields** button:

1. Place the caret inside the block you want to configure.
2. Click **Generate fields** when the sidebar has no field definitions. This sends
   a request to the host's AI assistant with the selected block, variant, and
   library sources.
3. Review the assistant's proposed changes to the matching library document.
   The fields should describe the library template, not extra content added to
   the current page. Keep the template content and other metadata intact.
4. Save the library changes and click **Refresh** in the sidebar to reload them.
5. Repeat for every variant you want to support.

If existing metadata is invalid, the sidebar offers **Repair fields** instead.
Review the repair and refresh the library in the same way. AI generation requires
a host that supports sending prompts to its assistant; it does not generate
fields locally in the sidebar.

### Manually

In the library document, add a `fields` property to the block variant's
**Library Metadata** table. Its value must be a nested table with:

- A first row containing a single cell titled **Fields**, spanning the table's
  columns.
- Content rows that mirror the library block's content rows, with the same cell
  order and spans. Do not copy the block name/variant header as a content row.
- One paragraph per field label inside each cell, in the same order as the
  content it describes. Multiple fields in one cell need multiple paragraphs,
  not additional table rows.

For example, here's a hero block configuration:

![Example of manually configured fields metadata](docs/manual-fields.png)

Count each heading, paragraph, image/picture, or whole list as one field.
Inline formatting and links do not need additional labels. For blockquotes,
label the text blocks inside the quote rather than the wrapper. Empty spacer
paragraphs around image-only content do not need labels.

Use **IGNORE** as a label to hide a field while keeping its position. For example,
in a key/value row containing `Color` and `Green`, label the key cell `IGNORE`
and the value cell `Color`. Do not remove the hidden field's position from the
metadata, or later labels will no longer match the template.

### Repeating items

For blocks such as Cards where each content row is a repeating item, add an entry
to the block library index's `editor` sheet:

| block | property |
| --- | --- |
| cards | multi |

Use the block's base name, without its variant. Repetition is determined by this
configuration, not by the block name or by similar-looking rows.

For a `multi` block, the fields table must contain **exactly two rows**: the
**Fields** header and one row describing the first item's cells and fields.
Every item reuses that schema, even if the library template contains several
sample items. The first item also supplies the template for adding new items.
When duplicate templates exist, **Add item** uses the same selected template as
its fields. Adding items is unavailable while that template loads.

Without `multi` configuration, field metadata must describe **all** content rows
in the library template. A list inside a cell is still one field; it is not the
same as a repeating block item.

### Dropdown options

You can provide predefined choices through the block library index's `options`
sheet:

| blocks | key | values | type |
| --- | --- | --- | --- |
| hero | Color | Green=green\|Blue=blue\|Purple=purple | |
| all | Size | Small=s\|Medium=m\|Large=l | radio |

`blocks` is a comma-separated list of block names, or `all` for shared options.
For simple key/value rows, `key` matches the key in the block's key/value row, so
the value gets that list automatically. Any other text field can use a list by
naming its `key` in the `options` column of the `fields` sheet (see
[Field settings](#field-settings)). Keys ignore case and extra spaces. Keys starting with
`variant:` (case-insensitive) are reserved for [variant groups](#variant-groups)
and are never used as field option lists.

Separate choices with `|`; `Label=value` provides a display label and a stored
value. If `=value` is omitted, the label itself is stored; `=value` alone shows the
value as its label. Empty choices are ignored. These options are separate from the
field labels in Library Metadata.

`type` is optional: `radio` shows radio buttons; `select`, blank or any other
value shows a dropdown. A row for the block wins over an `all` row with the same
key, and among rows for the same block and key the last one with choices wins.

Option lists are closed: only option values are written to the document. A value
already in the document that is not in the list is kept and shown with a warning
until you choose a listed option. Matching is exact, including case. In a list
whose items use an option list, **Add item** starts the new item at the first option.

### Field settings

To guide authors, add a `fields` sheet to the block library index. Each row adds
settings to one field, identified by its label in the block's **Fields** metadata,
or defines an on/off switch that toggles a variant token, with its own label.
Keep the blocks sheet first in the index; `fields` is an additional sheet, like
`options`.

| block | variant | field | type | help | placeholder | default | options | token | optional | section |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| all | | Title | | Keep titles under 60 characters. | | | | | | |
| hero | | Title | | | Enter a headline | | | | | Content |
| hero | dark | Call to action | textarea | Shown on the dark background. | | Learn more | | | | Content |
| hero, cards | dark, large | Title | | Use a short title on large dark blocks. | | | | | | |
| cards | | Tag | | Shown on the card corner. | Choose a size | m | Size | | | Content |
| hero | | Badge size | select | | | | Size | | | Appearance |
| hero | | Bleed | boolean | Extend to the edges. | | | | bleed | | |
| hero | | Scale | | Adjust the scale. | | 1.2 | | | yes | |

- `block` is a comma-separated list of block names, or `all` for every block.
  Names are matched like block names elsewhere: case, spaces, hyphens and
  underscores are ignored.
- `variant` is optional. A comma-separated list of variant tokens applies the row
  only when the block has **all** of those tokens, in any order or case.
- `field` matches a Fields label, ignoring case and extra spaces. Fields that share
  a label share its settings. Labels with no matching field are ignored, except
  switches, which need no Fields cell.
- `section` is optional and assigns a field to a collapsible section, open by
  default. Values are trimmed; a blank cell inherits an earlier assignment and
  never clears it. Names ignore case and extra spaces for grouping; the first
  configured member supplies the displayed spelling and position, even when
  hidden by `show-when`. Fields keep metadata order inside each section;
  unsectioned fields keep their existing positions. All-hidden sections are
  omitted. Open state is remembered in memory per block name, variant tokens
  and section name, shared by repeating items; switching away and back restores
  it, but reloading does not. Sections apply only to ordinary block fields and
  expanded repeating items, not optional-row fields, token switches or the
  variant picker. This is layout only: collapsing keeps controls and unsaved
  rich text drafts mounted, changes no content and adds no save operation.
- `type` is optional. `text` keeps the field's current control. `textarea` shows a
  multi-line text box for a single-line text field. `number` only validates the
  value as a number; it does not change the control. A field that is already
  multi-line is never narrowed to one line, and dropdowns, lists and images keep
  their controls. For a field with an option list, `select` shows a dropdown and
  `radio` shows radio buttons; this overrides the list's own `type` on the
  `options` sheet. `boolean` with a `token` shows an on/off switch that adds or
  removes that variant token in the block header (see below). It does not store
  a true/false value in a cell and never changes a content field with the same
  label, so give the switch its own label. `video` edits the destination of a
  field's link as a video URL (see [Video](#video)). Any other value is ignored
  for now.
- `options` is optional. It names a `key` on the `options` sheet, and any text
  field then offers only that list's choices, ahead of a key/value row's own key.
  If the key has no choices, the field keeps the control it would have without
  it, and a `type` in the same row does not change it. On a list field, each item
  gets the list. A linked field uses the typed link controls for its destination
  (see [Links and button styles](#links-and-button-styles)).
- `help` is shown under the field and announced as the control's description.
- `placeholder` is shown in an empty text box, or in a dropdown with no selection
  instead of "Please Select". Radio buttons have no placeholder.
- `token` is the variant token a `boolean` switch adds or removes. It is matched
  like block names; a token containing `,` or `)` is ignored.
- `default` is shown under the field as `Default: …` for reference (it never
  turns a switch on). When an
  optional row is added, a nonempty default is inserted into its writable text
  fields as plain text. Existing rows are never rewritten by defaults.
- `optional` makes the field's whole row optional in non-repeating blocks.
  Trimmed, case-insensitive `true`, `yes`, `y`, `1`, and `x` enable it; `false`,
  `no`, `n`, and `0` disable it. Blank or invalid values inherit earlier settings.
  An explicit false overrides an inherited true using the same precedence below.
- `required` is optional. A recognized true value (as for `optional`) reports
  `Required` when the value is empty or only whitespace; a false value clears an
  inherited requirement.
- `min` and `max` are optional inclusive bounds written as plain decimals (such as
  `0`, `10`, `-5` or `0.5`; hex and exponents are ignored). For text they limit the
  character count (whole, non-negative numbers only; each emoji counts as one). For
  `type` = `number` they limit the value, and `Enter a number.` is shown when the
  value is not a plain decimal. If `min` ends up above `max`, both are ignored.
- `severity` is optional: `error` (the default) or `warning`. It has no effect on
  its own.
- `show-when` is optional. It shows the field only while another field of the
  same block (or the same repeating item) has a given value:
  - `Type is set`: the controlling field is not empty (`0` and `false` count as set).
  - `Type = custom`: it equals the value. Everything after the first `=` is one
    value, so `Type = a|b` matches the text `a|b`, and `Type = a or b` is one value.
  - `Size in s|m|l`: it equals one of the values.

  Names and values ignore case and extra spaces, like `field` labels. The
  controlling field must be a text field (text box, dropdown, radio buttons or a
  link's text); a rule can hide any field, including an image or list. For an
  option list, compare the stored option **value**, not its label. Visibility
  updates as you type or choose; text is still saved when focus leaves. If the
  controlling field is hidden, so is the field. Hiding never edits, clears or
  saves a value, and a hidden field is not validated. If the focused field is
  hidden, focus moves to the block name button.

  A rule fails open (the field stays visible) when it is malformed or unsupported
  (`!=`, `==`, `>`, `is not set`, `Type =`, `Type in a||b`), names an unknown,
  ignored or duplicated label, could mean more than one field (`Sign in link in
  a|b` with both `Sign` and `Sign in link` fields), or is part of a cycle.

Column names are case-insensitive. Sheet values are always shown as plain text.

| block | variant | field | type | required | min | max | severity |
| --- | --- | --- | --- | --- | --- | --- | --- |
| all | | Title | | true | | 60 | |
| cards | | Links | | | | 40 | warning |
| stats | | Count | number | true | 0 | 100 | |

**Precedence.** Rows that apply to the selected block are applied in this order,
and later rows override earlier ones:

1. `all` rows without a variant.
2. Rows naming the block without a variant.
3. Rows with a variant whose tokens are all present, the most specific last:
   rows with fewer tokens first; at the same count, `all` rows before rows that
   name the block.

Rows of the same rank apply in sheet order (and in library source order when
several indexes have a `fields` sheet), so the later row wins. A row that lists
both `all` and the block counts as naming the block. Each row overrides only the
columns it fills in: blank or invalid cells inherit the earlier valid value, so
an unsupported `type` or rule value never replaces a valid one. A blank cell
cannot clear an inherited value.

**On/off switches.** A switch toggles one variant token; it is not a stored
true/false value. A switch appears after the variant controls, even without a
Fields template. On adds its token to the header (`Hero (dark, bleed)`); off
removes only that token. Content rows are never changed. A row may qualify itself
with its own token (`variant` = `bleed`, `token` = `bleed`): switches are resolved
as if their own token were present, so they stay available when off, while other
`variant` tokens must already be on the block. If a label's rows name more than
one token, that label gets no switch. Switches
may share tokens with variant groups; both controls show the same header state.

**Validation.** Rules apply to editable text fields (a link's text, not its URL)
and, for a list, to each item's text; option-backed fields are checked as text.
A `required` list with no items, or image with no source, reports `Required` on
its Add item or Replace image button. An empty optional value is never checked.
Separately from these configured rules, every editable image gets automatic alt
text warnings on its **Alt text** field, or on **Decorative** when it is checked
(see [Alt text](#alt-text)). Validation is advisory: it never blocks edits.

For a list field, the help and default notes appear once below the list, and the
placeholder and description apply to each item's text box, dropdown or radio
group. For an image, the
notes appear below **Replace image**; `placeholder` and `type` do not apply.

**Optional rows.** Keep the complete example in the library, including every
optional row, and mirror all its cells and fields in the Fields metadata.
For example, the library row `scale | 1.2` has metadata `IGNORE | Scale`;
the Scale settings row above lets authors use **Add Scale** and **Remove Scale**.
Any nonblank, non-`IGNORE` field label marked optional makes its row optional.
The first labelled field supplies the row's control name. Repeating (`multi`)
blocks and templates without optional rows keep their existing behavior.

New optional rows use two cells: a fixed key and its value. A fixed key requires
exactly one nonempty text field in the example's first cell and blank or `IGNORE`
metadata for that field. Keys match ignoring case and collapsed whitespace, not
punctuation. If that first field is editable, the row is positional instead.
Single-cell `key: value` lines are not parsed as keys, and neither is a first
cell the sidebar cannot read whole, such as words around a link.

Legacy positional rows, such as a Form intro and disclaimer, stay in template
order between matched keys and uniquely shaped required rows. Ambiguous
intervals stay read-only while independently identified rows stay editable.
A sole same-shaped replacement cannot be distinguished from the original
positional row; use fixed keys when stable identity is needed.

**Add** places the example row before its nearest identified successor in
template order, otherwise after its nearest predecessor, otherwise at the end.
Crossed anchors append a fixed-key row; the new row, with its defaults, must
preserve existing bindings and extra rows, or the sidebar says “Add this row in
the document.” Defaults are applied only to writable labelled text (only the value
cell for fixed-key rows). Empty or unset defaults preserve the example; `0` and
`false` are real text. Uniformly formatted writable text accepts defaults;
inherently read-only rich text, images and lists keep the example content.

**Remove** deletes the identified page row, even if reordered. The final content
row cannot be removed: its disabled button has a visible explanation. Required
rows have no Remove control. Rows that match no template row, or repeat a key,
are listed by label in a note under the fields; edit them in the document.
For a duplicate page key, the first occurrence is identified and later ones
are read-only extras; Remove is offered only when the row becomes absent or a
later duplicate with the same key takes over, without changing other row bindings
or extras. Otherwise the sidebar says “Remove this row in the document.”
Duplicate template keys disable only those rows, not unrelated unique keys.
After a successful Add, focus moves to an editable control in the new row,
its Remove button, or the selected-block button; after Remove it moves to Add
or the selected-block button. Focus moves only if it fell to the page during the
save and the same block is still selected; a control you focused in the meantime
keeps focus.

**Inline messages and summary.** Issues appear below each control as soon as a
block is selected and update as you type. Errors set `aria-invalid`; warnings are
prefixed with `Warning: `. A summary at the top of the form lists every issue;
activating one opens its repeating item and field section if needed before
focusing the control.

**Known limitation.** For dropdowns, the description (help, default and any
off-list warning) and the validation attributes are set on the
outer picker element only. The picker does not pass them to its inner button, so
screen readers may not announce the help text or validation state when the
dropdown has focus; they are still shown on screen, and issues also appear in the
summary. A supported way to forward them depends on a future picker update.

**Validation event.** `<ew-block-properties>` exposes the current result on its
`validation` property and dispatches a bubbling, composed `ew-block-validation`
event whenever that result changes:

```js
{
  block: 'Cards', variant: '', documentId: 'doc',
  target: { attribute: 'source-block', index: 10 },
  valid: false, // false only when an issue has severity 'error'
  issues: [
    { field: 'Title', itemIndex: 0, severity: 'error', message: 'Required' },
    { field: 'Links', itemIndex: 0, listItemIndex: 1, severity: 'warning', message: 'Use 40 characters or fewer.' },
  ],
}
```

`itemIndex` and `listItemIndex` are zero-based and present only when they apply.
Nothing is sent before the first selection; deselecting sends one cleared result
(`block: ''`, `target: null`, `valid: true`, `issues: []`).

### Variant groups

To let authors combine variant tokens without a library example for every
combination, add `variant:` rows to the library index's `options` sheet:

| blocks | key | values | type |
| --- | --- | --- | --- |
| hero | variant: Theme | Light=light\|Dark=dark | one |
| hero, cards | variant: Layout | Wide=wide\|Tall=tall | many |

- `blocks` names the blocks, matched like block names. `all` is not a wildcard
  here.
- `key` is `variant:` followed by the group name. These rows never appear as
  field dropdown options. A later valid row for the same group replaces the
  earlier one.
- `values` lists `Label=token` entries separated by `|`; a bare `token` is its
  own label. Tokens containing `,` or `)` cannot be written in the header, so
  they are shown as read-only notes.
- `type` is `one` (default: a dropdown with **None**) or `many` (checkboxes).

Changing a group rewrites the header as `Name (token, token)`, or `Name` when no
tokens remain. Only that group's tokens change; new ones take the place of the
first removed one. Tokens outside every group and switch are kept and listed as
read-only text. If a `one` group already has several tokens, the dropdown shows them all
until the author picks one or **None**. On a `div` block a multi-word token is
written as one hyphenated class, as EDS renders it. Without groups, the sidebar
keeps the single **Variant** dropdown. It ignores switch tokens that no option
contains and keeps them when another option or **No variant** is chosen.

**Closest example.** When no library example has the block's exact tokens (in
any order), fields come from the example of the same block whose tokens are all
on the block, preferring fields that fit the block, then any fields, then no
`fields` metadata, then broken metadata, and then the most tokens. Field
settings still use the full variant. **Generate fields** targets the selected
variant, and a fallback example's broken metadata is never offered for
**Repair fields**.

#### Video

Set `type` to `video` on a field whose cell holds one link to the video, as EDS
video blocks are authored. The sidebar shows the field label, one **URL** input
and a **Preview** button.

| block | variant | field | type | help |
| --- | --- | --- | --- | --- |
| video | | Video | video | Paste the video URL. |

- Only the link's `href` is written. Its text, button style and any surrounding
  markup are kept. The site's link types do not apply: the URL is checked like a
  plain link (`http`, `https`, `mailto`, `tel` or a relative link, with no
  whitespace) and an invalid URL shows an error and writes nothing.
- **Preview** loads nothing until you select it. A direct `https` link to a
  `.mp4`, `.webm` or `.mov` file opens a native player with controls that
  never autoplays, with `preload="none"` so the browser is asked not to
  download the video until you play it. Any other
  absolute URL, such as a YouTube or Vimeo page, gets an **Open video** link in a
  new tab instead; the sidebar never embeds third-party players. A relative link
  has no preview.
- A cell with no link keeps its text control, with a note to link the video URL
  in the document. The sidebar does not create the link.
- Only text fields use the type. Images (including a picture wrapped in a video
  link) and lists keep their controls. Poster and title stay separate fields.

Open questions, not handled yet: choosing or uploading a video (host asset
picker, AEM Assets / Dynamic Media, a provider such as Wistia), provider embeds
and thumbnails as a poster default, whether a site's CSP or CORS settings allow
the preview player to load from its video host, and whether the link text
should follow the URL when it is the URL itself.

#### Rich text

Set `type` to `richtext` to edit a whole cell with formatting. The field must be
the only label in its Fields metadata cell. Two more columns limit what authors
can use; blank means everything, and they inherit like the other columns:

| block | variant | field | type | marks | styles |
| --- | --- | --- | --- | --- | --- |
| hero | | Body | richtext | strong, em, link | body, h2, eyebrow |

- `marks` is a comma-separated list of `strong`, `em`, `link`, `lists` and
  `buttons`.
- `styles` is a comma-separated list of `body`, `h1` to `h6` and the names of
  the site's custom styles (see below).
- An unknown value is shown as a configuration error instead of an editor.

The cell is stored as plain HTML: paragraphs, `h1`–`h6`, `ul`/`ol` lists,
`strong`, `em`, line breaks and links (`http`, `https`, `mailto`, `tel` or a
relative link on the site). A button is a paragraph holding only a link wrapped
in `strong` or `em`, or both (author-kit's rule, limited to paragraphs). Marks
are written the way DA stores them: `em` outside `strong` outside the link.

##### Site settings

Without any setup the editor follows author-kit: **Bold** (`strong`) and
**Italic** (`em`, shown in italic), no custom styles, and three button variants:
**Primary** (`strong`), **Secondary** (`em`) and **Accent** (`em` and `strong`).
A site whose code renders these differently can say so in an optional
`richtext` sheet in its block library index, next to `fields`:

| kind | name | label | value |
| --- | --- | --- | --- |
| style | eyebrow | Eyebrow | `[[eyebrow\|{text}]]` |
| button | primary | Primary | strong |
| button | glass | Glass | em strong |
| mark | em | Accent | |
| preview | | | /styles/rich-text-preview.css |

- `style` adds a paragraph style. `value` is how the site's code expects it
  stored, with `{text}` once and text on both sides of it; the example stores an
  eyebrow as `<p>[[eyebrow|text]]</p>`. Its `name` can then be listed in
  `styles`, and `label` is shown in **Text style**.
- `button` rows replace the default variants. `value` is `strong`, `em` or
  `em strong`, and `label` is shown in **Button style** across the sidebar,
  **Link**, **Add button** and **Edit button**. A
  button whose variant the site does not list stays editable but cannot be
  extended, and its variant is shown as **Current style**.
- `mark` relabels `strong` or `em` in the toolbar.
- `preview` is a stylesheet for the editing surface. It must be an `https` URL
  on the same origin as the library index (a relative path is read from the
  index), so a library served over `http` locally cannot use one. It is
  fetched the same way as the index, with DA authentication on
  `content.da.live`, once per URL, and applied to the editor's shadow root
  when it arrives; fields do not wait for it. `@import` rules in it are
  ignored. If it cannot be fetched, rich text fields show a warning above the
  editor and go on working without the site's styling, and it is not fetched
  again until the library is reloaded. It can style
  `p[data-style="<name>"]` for a custom style, `p[data-buttons]` for a row of
  buttons and `[data-button="<name>"]` for each button's text (empty for a
  variant the site does not list).
`name` and `kind` are case-insensitive, `label` defaults to `name`, and empty
rows are skipped. A row the editor cannot use, or a name
or button value set twice, shows a configuration error on every rich text field
instead of an editor; only the first of a repeated row is kept.

Bold and Italic work like a document editor: a button shows as on only when the
whole selection has the mark, and clicking it adds the mark unless the whole
selection already has it.

A cell is read using DA's own parser, which the sidebar loads from da.live the
first time a block with a `richtext` field is selected. Blocks without one never
load it. While it loads, the field shows **Loading editor…**. If it cannot load,
the field shows that the rich text editor is unavailable, writes nothing, and
the block's other fields keep working.

A cell the editor cannot keep exactly stays read-only, and the sidebar says so
without quoting the content. Examples are images, tables, underline, link
targets, unsafe links or unknown attributes. The editor never rewrites such a
cell.

Formatting that the field's `marks` or `styles` do not offer but the cell
already has, such as a button in a field without `buttons`, stays
editable. You can keep it, delete it or remove it, but you cannot extend it.
When the selection has such formatting, the toolbar shows **Bold**, **Italic**,
**Remove link**, the text style or the list button for it, to remove it only.
Typing, pasting or dropping inside it, or applying it elsewhere, is refused with
a notice and changes nothing. Undo cannot bring it back once the field's
settings change or you move to another cell.

Editing works like a document editor:
- **Enter** starts a new paragraph, or a new list item in a list.
- **Shift+Enter** breaks the line.
- **Tab** and **Shift+Tab** indent and outdent list items.
- **Ctrl/Cmd+B**, **Ctrl/Cmd+I** and **Ctrl/Cmd+Z** (redo **Ctrl/Cmd+Shift+Z**
  or **Ctrl/Cmd+Y**) work as usual.
- Text typed right after a link is not linked. Text typed at the start or end
  of a button goes in a new paragraph, so the button stays whole. A new line or
  paragraph after a button does not carry its formatting.
- Text committed by an input method inside a link stays in the link.

The toolbar has:
- **Text style**.
- **Bold** and **Italic**, or the site's labels for them.
- **Link**, which edits or removes the whole link or button around the
  selection, and lets you set its link type (when the site lists any), optional
  hash and button style when the paragraph allows it.
- **Bulleted list** and **Numbered list** (`lists`).
- **Add button** and **Edit button** (`buttons`), which add or change a button
  paragraph as a whole, including its label, link type, optional hash and button
  style.
- **Undo** and **Redo**.

Controls the field does not allow are not offered.

##### Links and button styles

Both sidebar linked fields and the rich text **Link**, **Add button** and
**Edit button** panels use the same link controls and store plain DA anchors.
The editor has no link types of its own: the site lists them under `links` in
its Block Editor settings file, in the order the **Link type** select offers
them.

###### Block Editor settings file

A developer adds `tools/block-editor/settings.json` to the site's code
repository, the same way `tools/sidekick/config.json` configures Sidekick. There
is no sheet row for it. The editor reads it from the site's code origin for the
current organization and site, `https://<ref>--<site>--<org>.aem.live`, the same
origin it uses for relative library paths (`ref` is `main` unless the extension
URL sets `ref`). With `ref=local`, it reads it from the `live` origin, which
must be `https`; a local `http` server gets no settings file.

The file is fetched without DA authentication, once per URL, while the block's
template is found; fields wait for it. It is fetched again only after the
library reloads. A missing file (404), or a request the browser blocks (no CORS
headers, or a network failure), means plain links with no error: a site that
has not set up the file looks exactly like that. Any other HTTP error, invalid
JSON, or a file that is not a JSON object means plain links and an error in the
link controls. Other rich text settings keep working.

The extension runs on a different origin from the site, so the site must send
`Access-Control-Allow-Origin` for `/tools/block-editor/settings.json`, or the
browser blocks the file and links stay plain without an error. Set it in the
site's custom HTTP headers (the `headers` part of the AEM configuration
service), for example:

```json
{
  "/tools/block-editor/settings.json": [
    { "key": "access-control-allow-origin", "value": "*" }
  ]
}
```

This example has not been checked against the current aem.live documentation;
confirm the exact format there (custom HTTP headers) before relying on it. Any
value that allows the extension's origin works; the file holds no secrets.

The file is a JSON object. Only `links` is read so far; other keys are ignored,
so later versions can add settings to the same file:

```json
{
  "links": [
    { "name": "internal", "label": "Internal", "prefix": "/", "input": "Path", "hash": true },
    { "name": "external", "label": "External", "prefix": "https://", "input": "URL", "hash": true },
    { "name": "email", "label": "Email", "prefix": "mailto:", "input": "Email address" },
    { "name": "download", "label": "Download", "prefix": "/files/" }
  ]
}
```

- `name` (required): lowercase letters, digits and `-`, starting with a letter,
  unique in the list.
- `label` (required): shown in **Link type**.
- `prefix` (required) and `suffix` (optional): the text stored before and after
  what the author enters. Neither may contain whitespace, control characters,
  `#`, `{`, `}` or `\`, and `prefix` + a value + `suffix` must be a site path
  starting with `/` (not `//`) or an `http:`, `https:`, `mailto:` or `tel:`
  URL.
- `input` (optional): the label of the destination input; **Destination** by
  default.
- `hash` (optional, `true` or `false`): shows **Hash (optional)** for the type.

An entry that breaks these rules, or repeats an earlier `name`, is skipped, and
the link controls name every skipped entry. If `links` is not a list, links use
a plain URL with that error. A file without `links` uses a plain URL with no
error.

- **Destination**: the link is stored as `prefix` + destination + `suffix`. The
  destination is trimmed, and a pasted `prefix` is not repeated (a scheme such
  as `MAILTO:` matches in any case). It cannot be empty, contain whitespace or
  backslashes, start with `//`, or start with a scheme of its own. After a
  prefix ending in `//`, a host and port such as `x.test:8080` is allowed, but
  another `scheme://` is not, and the link must have a host: `/docs` is refused
  for an `https://` prefix rather than stored as `https:///docs`. A prefix that
  always leaves the host empty, such as `https:///`, is skipped. The editor does not encode or check the destination
  beyond that and the safety rules below; the site's code is responsible for
  what each type means.
- **Hash (optional)**: shown only for types with `"hash": true`. Enter a
  fragment with or without a leading `#` (without whitespace or another `#`); it
  is stored as `#<hash>` after the suffix. A URL pasted with a `#fragment` into
  the destination keeps it there; on apply it is stored as the link's hash, and
  it must match **Hash (optional)** if both are filled. Types without `hash`
  reject a `#` in the destination.
- **Opening a link**: the type whose `prefix` and `suffix` match the stored href
  (ignoring a `#fragment` for types with `hash`) is selected, preferring the
  longest `prefix` and then the earlier entry; the destination is the text
  between them. A link that matches no type shows **Current link** in
  **Link type** and keeps its href as it is until you change its type or destination.
- **Plain mode**: without a settings file, without `links`, or with no valid
  link types, there
  is no **Link type** select and no hash: one **URL** input holds the whole
  href, trimmed, and it must pass the safety rules below.
- **Button style**: chooses **Text link** (no wrapper) or one of the configured
  `richtext` button variants (**Primary** = `strong`, **Secondary** = `em`,
  **Accent** = `em` + `strong` by default), written in canonical DA order
  (`<em><strong><a href="...">...</a></strong></em>`). Style selection is offered
  only when the link is the sole content of an editable paragraph (or a uniform
  button run in a rich text button row, where **Text link** is disabled so
  neighboring buttons in the row are not reclassified). Headings, list items and
  links mixed with prose keep their text formatting and do not offer button
  styles. In rich text, offered styles also follow the field's `link` and
  `buttons` capabilities.
- **Existing links and save lifecycle**: unsafe schemes (`javascript:`, `data:`,
  `vbscript:`), credentials in URLs and control characters are always rejected.
  These rules apply to every link type and to plain mode, and the settings file
  cannot loosen them. Existing links that match no configured type are
  preserved as-is until you change their destination or type. In the sidebar,
  link changes are applied as one update when focus leaves the link group or
  when you press **Enter** in the destination or hash input; moving between
  controls inside the group or leaving without a change writes nothing. In the
  rich text panel, **Apply** or **Add** updates the editor draft as a single
  undo step, and **Save changes** writes the cell to the page.

Pasting and dropping keep text, paragraphs, headings, lists, line breaks, bold,
italic and safe absolute links, then apply the field's settings. Scripts,
frames, images, styles, attributes and other markup are dropped, and so are
unsafe links (their text is kept). A pasted or dropped relative link would point
somewhere else on this site, so the editor asks first: **Paste without links**
inserts the text without its links, and **Cancel** inserts nothing.

Rich text is not saved on blur. Select **Save changes** to write the cell, or
**Discard changes** to return to the saved content. Typing back to the saved
content also clears the draft. Two values are the same when DA would store them
the same way, so a canvas update that only re-normalizes the cell is not a
conflict. DA's live editing markup, such as collaborators' cursors, is ignored.

If the block really changed on the canvas since you started editing, the save is
refused as a conflict (`STALE_LIVE`) and your draft is kept until you discard
it. After a save, the sidebar accepts what the page returned for that exact
write as the new saved value, even if a newer canvas update arrived first. If
the page's reply cannot be read, or the write failed or timed out, the draft is
kept and nothing is retried. **Save changes** is refused until the page sends a
newer version of the document, because the write may have landed. Other fields
stay strict: if the stored text differs from what was sent, the save is treated
as a conflict.

The formatting toolbar is one Tab stop: move between its controls with the arrow
keys, Home and End. In the Link or Button panel, Escape closes the panel without
applying it and returns focus to the toolbar button that opened it.

## Using the sidebar

Place the caret anywhere inside a block; selecting text is unnecessary. Moving
to another block updates the sidebar, and moving outside all blocks clears it.

| Task | How |
| --- | --- |
| Edit a video link | Change the **URL** of a `video` field and move focus away. Select **Preview** to check it (see [Video](#video)). |
| Edit text or links | Change the field and move focus away to apply it. Simple links expose their text and destination. Rich text fields are the exception: select **Save changes** (see [Rich text](#rich-text)). |
| Change a configured value | Select an option from its dropdown or radio buttons. |
| Change the variant | Use the variant group controls, on/off switches, or **Variant** when no groups are configured to update the block's variant tokens (`Name (token, token)`). Groups and switches keep other tokens. |
| Replace the block | Click the block name to open the canvas's existing **Blocks** library and choose a replacement template. |
| Edit repeating items | Expand an item to show its fields. Use **Add item** or its delete button to change the item count. |
| Duplicate a repeating item | Select the item's **Duplicate item** button. An exact copy is inserted below it, then opened and focused (see [Duplicating an item](#duplicating-an-item)). |
| Reorder repeating items | Drag an item by its header, or focus the item and press **Alt+ArrowUp** / **Alt+ArrowDown**. |
| Edit lists | Change individual items, or use the list controls to add, delete, and reorder them. |
| Replace an image | Click **Replace image** and choose a PNG, JPEG, GIF, or SVG file up to 20 MB. |
| Edit image alt text | Type in **Alt text** below the image, then press **Enter** or move focus away to apply it. Check **Decorative** for an image that needs no description. |

Image uploads are stored with a unique filename in the document's media folder,
so replacing an image does not overwrite an asset used elsewhere. Enclosing
links are preserved. AEM Assets browsing is not supported.

### Alt text

Each editable image has an **Alt text** field and a **Decorative** checkbox;
images the sidebar shows read-only have neither. Alt text is written exactly as
typed; if the page stores it differently, for example with spaces collapsed, the
field shows the stored text. Clearing the alt text, or editing it to only
spaces, removes the `alt` attribute; moving focus through existing alt text of
only spaces without changing it leaves it as is. Checking **Decorative** writes an empty `alt=""`, which tells screen
readers to skip the image, and disables the text field; unchecking
**Decorative** removes the alt attribute again. An image with no alt attribute,
or alt text of only spaces, shows the warning "Add alt text or mark the image
decorative."

Replacing an image keeps its existing alt text and shows the warning "Check alt
text for the new image" until you review it: apply new alt text, check or
uncheck **Decorative**, or press **Enter** in the unchanged alt field to confirm
the kept text. Typing, moving focus away without a change, a failed or
discarded change, and edits to other fields do not clear it. If the same image
appears more than once in the page, each copy shows the warning until it is
reviewed. Moving, adding or removing a copy shows the warning again on every
copy, even if the page later returns to its earlier arrangement, and another
person changing a reviewed copy's alt text shows it again on that copy.

The Check alt text reminder lasts only for this editing session: it is not
saved in the document and is gone after you reload or reopen the editor. A
successful sidebar update means the live editor accepted the alt text, not that
it has been saved. Whether DA keeps an empty `alt=""` apart from a missing alt
after saving and reloading has not been verified.

Other fields have no separate sidebar save step. Changes enter the live editor
and follow its normal autosave; a successful sidebar update is not a separate
confirmation that durable saving has finished. Rich text fields are the
exception: they are written only when you select **Save changes**, and the
written cell then follows the same autosave.

### Duplicating an item

On a `multi` block, each item has a **Duplicate item** button (named
“Duplicate item 2” and so on) beside its delete button. Unlike **Add item**,
which inserts the empty template row, it copies the item's stored row,
including its row and cell attributes, images and links, and inserts the copy
directly below it in one guarded write. The copy is then expanded and receives
focus, unless you have moved focus elsewhere meanwhile. It works the same with
a [block model](#block-models) and needs no model setting: the copy gets the
model's fields like any other item.

- If the item, or any item below it in the block, has unsaved changes, such
  as a rich text draft, the sidebar asks you to save or discard them first.
  The copy matches what you see, and no change ends up on a different item
  when the items below move down. Changes to items above it do not block.
- If the copy cannot be proven identical to the source row, or any other part
  of the block would not be kept exactly, for example because a row holds
  text outside its cells, the write is refused with `NOT_LOSSLESS` and nothing
  changes. Copy that item in the document instead.
- There is no item limit to check: field `max` settings limit a value's
  length, not the number of items.
- Duplicating a whole block, and copying items between blocks, are not
  supported here; whole-block duplication needs a host action.
- Open question: ids, anchors and other unique attributes are copied
  unchanged, so a duplicated item can repeat an `id`. No rewriting policy
  exists yet.

## Troubleshooting and limitations

| Symptom | What to check |
| --- | --- |
| No fields appear | Place the caret inside a block, check that the Blocks library has a template for the block's exact variant (or a subset/base template whose tokens are all on the block), and add its fields metadata. |
| **Generate fields** or **Repair fields** appears | The matched template has missing or invalid field metadata (**Repair fields** is shown only for an exact variant match). Generate or repair it, save the library document, then click **Refresh**. |
| A field does not match the selected block structure | Compare the page block with its library template and check the metadata's row, cell, and field counts. Incompatible fields are not editable. |
| A field is read-only | Check document permissions and content structure. Mixed text/image fields and fields with multiple images are not editable through the sidebar. Complex rich or nested markup is editable only in a `richtext` field that can keep all of it (see [Rich text](#rich-text)). |
| A library template cannot load | Check its library entry and document availability, then click **Retry loading library**. Other successfully loaded templates remain usable. |
| An edit conflicts with a canvas update | Review the latest canvas content. **Discard changes** clears pending edits, including rich text drafts, and returns to the latest live values without reloading the document. A rich text field also has its own **Discard changes** for its draft. |
| The rich text editor is unavailable | The sidebar could not load DA's parser or editor from da.live. Reload the extension. Other fields keep working, and rich text fields stay read-only and write nothing. |
| A rich text change is refused with a notice | The field's `marks` or `styles` do not allow that formatting. The cell may already use it, but you can only keep or remove it. Ask for the field's settings to be changed if authors need it. |
| `UNCONFIRMED` after **Save changes** | The page did not return a readable copy of the cell. Your draft is kept. Wait for the canvas to update, check the cell, then save again or discard. |

Edits are checked against the captured document and selected block before being
applied. If the selection moves or the document changes while you are editing,
the extension rejects the stale operation rather than overwriting newer content.
Failed updates are not automatically retried.

Avoid switching blocks while an image upload is in progress. If the document or
selection changes, the image replacement is rejected; an already-uploaded file
may remain unused in the media folder.
