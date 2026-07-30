# Failure recovery

## Login redirect

Symptom: a new page redirects to `sso.geiwohuo.com` or no product title input appears.

Stop the batch. Ask the user to log in, open 商品列表, and enter 发布记录. Re-run from the first unsaved index.

## Wrong search field

The correct SKC control is a `textarea` with placeholder:

`请输入SKC，单个SKC长度不超过100`

Do not use the adjacent 货号 input. A search returning no rows is not evidence that the SKC does not exist until this control is verified.

## Blank similar-product page

The script closes a blank form and retries once. If both attempts fail, stop. Keep the filtered 发布记录 page open and retry the same index after the UI is responsive.

## Lazy-loaded image area

The form may show only 基础信息 until `#LAYOUT_CONTENT` is scrolled. Do not conclude that the template lacks images before the script completes its loading sweep.

If the script reports zero original images, retry the same index once from a fresh form. Do not save an incomplete template.

## Original image rules

- One original detail image: preserve it, upload the new image, then drag the new image to position 1.
- Multiple originals: delete only the original card marked 主图, verify all other source URLs remain, upload the new image, then drag it to position 1.

Never delete a card merely because it is adjacent to the main image.

## Uploaded image stuck on 加载中

Scroll the loading card into view and wait for its image element. The upload API response alone is insufficient; require a rendered image card before dragging or saving.

## Manual binding

Select the row containing both `001` and `本地上传`, choose `SPU下所有商品`, submit, wait for `提交成功`, then click `不再上传`.

## Save failure

Require POST `/spmp/product/save_draft` and response body `code: "0"`. Treat timeouts, nonzero codes, or missing SPU values as failures. Do not advance the index.
