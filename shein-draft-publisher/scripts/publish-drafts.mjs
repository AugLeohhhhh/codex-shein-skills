import { chromium } from "file:///C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs";
import {
  FileBlob,
  SpreadsheetFile,
} from "file:///C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs";
import fs from "node:fs/promises";
import path from "node:path";

function getArgument(name, fallback) {
  return (
    process.argv
      .find((argument) => argument.startsWith(`${name}=`))
      ?.slice(name.length + 1) ?? fallback
  );
}

const SKC = getArgument("--skc", "");
const SOURCE_DIR = getArgument("--source-dir", "");
const WORKBOOK_PATH = getArgument("--workbook", "");
const SHEET_NAME = getArgument("--sheet", "IC表");
const PREFLIGHT_ONLY = process.argv.includes("--preflight");
const START_INDEX = Number(
  process.argv.find((arg) => arg.startsWith("--start="))?.split("=")[1] ?? "1",
);
const END_INDEX = Number(
  process.argv.find((arg) => arg.startsWith("--end="))?.split("=")[1] ?? "9999",
);

if (!SKC || !SOURCE_DIR || !WORKBOOK_PATH) {
  throw new Error("必须提供 --skc、--source-dir 和 --workbook。");
}

const workbookBlob = await FileBlob.load(WORKBOOK_PATH);
const workbook = await SpreadsheetFile.importXlsx(workbookBlob);
const titleRows = workbook.worksheets
  .getItem(SHEET_NAME)
  .getRange("A2:C101").values;
const imageNames = (await fs.readdir(SOURCE_DIR))
  .filter((name) => /\.(jpe?g|png|webp)$/i.test(name))
  .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
const jobs = imageNames.map((file, index) => ({
  index: index + 1,
  file,
  image: path.posix.join(SOURCE_DIR, file),
  title: String(titleRows[index]?.[1] ?? ""),
}));

if (jobs.some((job) => !job.title)) {
  throw new Error("图片数量超过可用标题数量，已停止。");
}

if (PREFLIGHT_ONLY) {
  console.log(
    `PREFLIGHT images=${jobs.length} titles=${titleRows.filter((row) => row?.[1]).length}`,
  );
  console.log(
    `FIRST ${JSON.stringify({ file: jobs[0]?.file, title: jobs[0]?.title })}`,
  );
  console.log(
    `LAST ${JSON.stringify({ file: jobs.at(-1)?.file, title: jobs.at(-1)?.title })}`,
  );
  process.exit(0);
}

const browser = await chromium.connectOverCDP("http://127.0.0.1:9223");
const context = browser.contexts()[0];
const controlPageCandidates = context
  .pages()
  .filter((page) => page.url().includes("/spmp/commdities/list"));
let controlPage;
for (const candidate of controlPageCandidates) {
  const text = await candidate.locator("body").innerText().catch(() => "");
  if (
    text.includes(SKC) &&
    text.includes("共 1 条记录") &&
    text.includes("发布相似商品")
  ) {
    controlPage = candidate;
    break;
  }
}
if (!controlPage) {
  throw new Error(
    `没有找到已在“发布记录”中筛选 ${SKC} 的控制页面，请先按 SKC 搜索。`,
  );
}

async function openSimilarProductPage() {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await controlPage.bringToFront();
    const targetRow = controlPage.locator("tr").filter({ hasText: SKC }).first();
    const newPagePromise = context.waitForEvent("page", { timeout: 15_000 });
    await targetRow.getByText("发布相似商品", { exact: true }).click();
    const page = await newPagePromise;
    try {
      await page
        .getByPlaceholder("最多输入250个字符")
        .first()
        .waitFor({ state: "visible", timeout: 45_000 });
      return page;
    } catch (error) {
      await page.close({ runBeforeUnload: false }).catch(() => {});
      if (attempt === 2) throw error;
      await controlPage.waitForTimeout(1_000);
    }
  }
  throw new Error("两次打开相似商品页面均失败。");
}

async function scrollToLoadProductForm(page) {
  const scroller = page.locator("#LAYOUT_CONTENT");
  await page.waitForTimeout(3_000);
  for (let y = 0; y <= 5500; y += 500) {
    await scroller.evaluate((element, value) => {
      element.scrollTop = value;
    }, y);
    await page.waitForTimeout(180);
  }
}

async function processJob(job) {
  const page = await openSimilarProductPage();
  try {
    await scrollToLoadProductForm(page);

    const mainLabel = page
      .locator("#spec_info")
      .getByText("主图", { exact: true });
    await mainLabel.waitFor({ state: "visible", timeout: 20_000 });
    await page
      .getByPlaceholder("最多输入250个字符")
      .first()
      .fill(job.title);
    await page
      .getByPlaceholder("非必填，不填则默认展示SPU标题")
      .fill(job.title);

    const oldMainCard = mainLabel.locator(
      'xpath=ancestor::div[contains(@class,"uploadImgItemExist")][1]',
    );
    const detailCell = oldMainCard.locator("xpath=ancestor::td[1]");
    const oldSources = await detailCell
      .locator('div[class*="uploadImgItemExist"] img')
      .evaluateAll((images) => images.map((image) => image.src));
    if (oldSources.length < 1) {
      throw new Error("模板没有任何原图，已停止。");
    }

    let remainingSources;
    if (oldSources.length > 1) {
      await oldMainCard.hover();
      await oldMainCard.locator('div[class*="closeBtn"]').click();
      await page.waitForTimeout(650);
      remainingSources = await detailCell
        .locator('div[class*="uploadImgItemExist"] img')
        .evaluateAll((images) => images.map((image) => image.src));
      if (
        remainingSources.length !== oldSources.length - 1 ||
        !oldSources.slice(1).every((source) =>
          remainingSources.includes(source),
        )
      ) {
        throw new Error("删除旧主图校验失败，已停止且未保存。");
      }
    } else {
      // 只有一张原图时保留它，上传新图后将原图自然降为副图。
      remainingSources = [...oldSources];
    }

    const uploadResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/spmp/image/upload_image"),
      { timeout: 30_000 },
    );
    await detailCell.locator('input[type="file"]').setInputFiles(job.image);
    const uploadBody = await (await uploadResponsePromise).json();
    if (uploadBody.code !== "0") {
      throw new Error(`图片上传失败：${JSON.stringify(uploadBody)}`);
    }

    const loadingCard = detailCell
      .locator('div[class*="uploadImgItemExist"]')
      .filter({ hasText: "加载中..." });
    if (await loadingCard.count()) {
      await loadingCard.last().scrollIntoViewIfNeeded();
    }
    const expectedDetailImageCount = remainingSources.length + 1;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const imageCount = await detailCell
        .locator('div[class*="uploadImgItemExist"] img')
        .count();
      if (imageCount === expectedDetailImageCount) break;
      await page.waitForTimeout(300);
    }

    const cards = detailCell.locator('div[class*="uploadImgItemExist"]');
    let cardInfo = await cards.evaluateAll((elements) =>
      elements.map((element, index) => ({
        index,
        src: element.querySelector("img")?.src ?? "",
      })),
    );
    let newIndex = cardInfo.find(
      (item) => item.src && !remainingSources.includes(item.src),
    )?.index;
    if (newIndex === undefined) {
      throw new Error("上传接口成功，但没有找到新图片卡片。");
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      cardInfo = await cards.evaluateAll((elements) =>
        elements.map((element, index) => ({
          index,
          src: element.querySelector("img")?.src ?? "",
        })),
      );
      newIndex = cardInfo.find(
        (item) => item.src && !remainingSources.includes(item.src),
      )?.index;
      if (newIndex === 0) break;

      const newCard = cards.nth(newIndex);
      const firstCard = cards.nth(0);
      await newCard.scrollIntoViewIfNeeded();
      const newBox = await newCard.boundingBox();
      const firstBox = await firstCard.boundingBox();
      if (!newBox || !firstBox) throw new Error("无法定位图片拖拽区域。");
      await page.mouse.move(
        newBox.x + newBox.width / 2,
        newBox.y + newBox.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        (newBox.x + firstBox.x) / 2,
        (newBox.y + firstBox.y) / 2,
        { steps: 8 },
      );
      await page.mouse.move(
        firstBox.x + 10,
        firstBox.y + firstBox.height / 2,
        { steps: 15 },
      );
      await page.waitForTimeout(450);
      await page.mouse.up();
      await page.waitForTimeout(850);
    }

    const finalCards = await cards.evaluateAll((elements) =>
      elements.map((element, index) => ({
        index,
        src: element.querySelector("img")?.src ?? "",
        text: element.innerText,
      })),
    );
    if (
      !finalCards[0]?.src ||
      remainingSources.includes(finalCards[0].src) ||
      !finalCards[0].text.includes("主图")
    ) {
      throw new Error("新图片没有成为主图，已停止且未保存。");
    }
    if (
      !remainingSources.every((source) =>
        finalCards.some((item) => item.src === source),
      )
    ) {
      throw new Error("副图数量或内容校验失败，已停止且未保存。");
    }

    await page.getByText("资质信息", { exact: true }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    const manualRow = page
      .locator("tr")
      .filter({ hasText: "玩具说明书（五国语言）" })
      .first();
    await manualRow.getByText("上传", { exact: true }).click();
    await page
      .getByText("上传内容", { exact: true })
      .waitFor({ state: "visible", timeout: 10_000 });
    const configuredManualRow = page
      .locator("tr")
      .filter({ hasText: /\b001\b/ })
      .filter({ hasText: "本地上传" })
      .first();
    await configuredManualRow
      .locator('[data-soui-role="checkbox-indicator"]')
      .click();
    await configuredManualRow.locator(".soui-select").first().click();
    await page.getByText("SPU下所有商品", { exact: true }).last().click();
    await page.getByText("提交", { exact: true }).last().click();
    await page
      .getByText("提交成功", { exact: true })
      .waitFor({ state: "visible", timeout: 10_000 });
    await page.getByText("不再上传", { exact: true }).click();

    const saveResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/spmp/product/save_draft"),
      { timeout: 30_000 },
    );
    await page.getByText("保存草稿", { exact: true }).last().click();
    const saveBody = await (await saveResponsePromise).json();
    if (saveBody.code !== "0") {
      throw new Error(`保存失败：${JSON.stringify(saveBody)}`);
    }

    return {
      index: job.index,
      file: job.file,
      title: job.title,
      status: "success",
      spu: saveBody.info?.spu_name ?? "",
      skc: SKC,
    };
  } catch (error) {
    console.error(
      `FAILED ${job.index}/${jobs.length} ${job.file}:`,
      error?.stack ?? error,
    );
    throw error;
  } finally {
    await page.close({ runBeforeUnload: false }).catch(() => {});
  }
}

console.log(
  `START images=${jobs.length} range=${START_INDEX}-${Math.min(END_INDEX, jobs.length)}`,
);
for (const job of jobs) {
  if (job.index < START_INDEX || job.index > END_INDEX) continue;
  const result = await processJob(job);
  console.log(`RESULT ${JSON.stringify(result)}`);
}
console.log("DONE");
process.exit(0);
