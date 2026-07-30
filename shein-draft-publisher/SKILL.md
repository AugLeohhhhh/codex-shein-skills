---
name: shein-draft-publisher
description: Create validated SHEIN Seller Hub product drafts in batches from a source SKC, an Excel title workbook, and a folder of product images. Use when the user asks to 发布相似商品, 自动上品, 批量保存草稿, replace SHEIN main images, bind the configured five-language toy manual, or resume an interrupted SHEIN draft batch. This skill is only for saving drafts; it must never publish products.
---

# SHEIN Draft Publisher

Create one SHEIN draft per image by reusing a product found in 发布记录. Keep the workflow deterministic and resumable.

## Required inputs

Collect or discover:

- Exact source SKC.
- Absolute `.xlsx` title workbook path.
- Absolute image folder path.
- Workbook sheet name, normally `IC表`.

Treat every image file in the folder as part of the batch. Before browser actions, report the image count and title count. Use the first N titles for N images, sorted by filename with numeric ordering.

## Safety invariants

- Never click `发布商品`.
- Only click `保存草稿`.
- Require `/spmp/product/save_draft` to return HTTP success and body `code: "0"`.
- Stop on the first unverified item; resume from its index after fixing the cause.
- Run item 1 alone before running the remainder of a new batch.
- If the template has one original detail image, preserve it as a secondary image.
- If the template has multiple original detail images, delete only the card currently marked `主图`; preserve every other original image.
- After upload, drag the new image to position 1 and verify its card contains `主图`.
- Bind configured manual `001` with scope `SPU下所有商品`.
- Do not continue when the user is logged out, the template is blank, the image area is incomplete, a secondary image is missing, or save validation fails.

## Workflow

### 1. Preflight the files

Use the spreadsheet skill to inspect the workbook rather than guessing its contents. Confirm titles are in column B beginning at row 2.

Run:

```powershell
node "<skill-dir>\scripts\publish-drafts.mjs" `
  --skc=<SKC> `
  --workbook="<absolute-xlsx-path>" `
  --source-dir="<absolute-image-folder>" `
  --sheet=IC表 `
  --preflight
```

Confirm the reported image count, available title count, first mapping, and last mapping with the user when the folder contains ambiguous or unrelated images.

### 2. Prepare Seller Hub

Use the visible Chrome session connected through CDP at `http://127.0.0.1:9223`.

1. Require the user to log in when the session redirects to SSO.
2. Navigate through `商品` → `商品列表` → `发布记录`.
3. Enter the SKC in the textarea whose placeholder is `请输入SKC，单个SKC长度不超过100`.
4. Do not put the SKC in the input whose placeholder mentions `货号`.
5. Click `搜索`.
6. Verify exactly one row contains the requested SKC and `发布相似商品`.

The script deliberately opens each form by clicking `发布相似商品` from this filtered control page. Do not replace this with direct URL navigation.

### 3. Test one draft

Run item 1 only:

```powershell
node "<skill-dir>\scripts\publish-drafts.mjs" `
  --skc=<SKC> `
  --workbook="<absolute-xlsx-path>" `
  --source-dir="<absolute-image-folder>" `
  --sheet=IC表 `
  --start=1 `
  --end=1
```

Report success only when output contains one `RESULT` record with `status: "success"` and a generated SPU.

### 4. Run the remaining batch

Resume with the next unsaved index:

```powershell
node "<skill-dir>\scripts\publish-drafts.mjs" `
  --skc=<SKC> `
  --workbook="<absolute-xlsx-path>" `
  --source-dir="<absolute-image-folder>" `
  --sheet=IC表 `
  --start=2 `
  --end=<image-count>
```

Use a long-running monitored execution. Keep the user informed during long batches. Never restart completed indexes after a failure.

### 5. Deliver an audit table

Create a CSV in the SHEIN project directory with:

- Sequence number
- Image filename
- Generated SPU
- Source SKC
- Status

Verify the CSV row count equals the number of successful `RESULT` records.

## Failure recovery

Read [references/failure-recovery.md](references/failure-recovery.md) when an item stops or the UI differs from expectations.

## Script

Use [scripts/publish-drafts.mjs](scripts/publish-drafts.mjs). Do not reimplement the browser workflow unless the Seller Hub DOM has materially changed.
