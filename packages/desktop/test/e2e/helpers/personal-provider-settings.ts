import {
  TID_MODEL_PROVIDER_API_FORMAT_ITEM,
  TID_MODEL_PROVIDER_API_FORMAT_TRIGGER,
  TID_MODEL_PROVIDER_API_KEY_INPUT,
  TID_MODEL_PROVIDER_ADD_HEADER_BUTTON,
  TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON,
  TID_MODEL_PROVIDER_BASE_URL_INPUT,
  TID_MODEL_PROVIDER_HEADER_NAME_INPUT,
  TID_MODEL_PROVIDER_HEADER_VALUE_INPUT,
  TID_MODEL_PROVIDER_NAME_EDIT_BUTTON,
  TID_MODEL_PROVIDER_NAME_INPUT,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_MODEL_PROVIDER_TEMPLATE_ITEM,
  testId,
} from "@zcode/shared/test-ids";
import type { ProviderApiType } from "@zcode/provider";
import {
  clickTestIdByDom,
  clickTestIdByWebDriver,
  readModelProviders,
  setInputValueByTestIdDom,
  waitForTestIdByDom,
} from "./desktop-app.js";

export interface PersonalProviderHeaderInput {
  name: string;
  value: string;
}

export async function createAndConfigurePersonalProvider({
  apiFormat,
  apiKey,
  baseURL,
  headers,
  providerName,
  templateId,
}: {
  apiFormat?: ProviderApiType;
  apiKey: string;
  baseURL: string;
  headers?: readonly PersonalProviderHeaderInput[];
  providerName: string;
  templateId?: string;
}) {
  const providerIdsBeforeCreate = templateId
    ? new Set((await readModelProviders()).map((provider) => provider.id))
    : null;
  // Template 选择只决定创建基线；点击具体卡片后才原子创建 Personal Provider。
  // 后续字段各自通过 blur / select 自动保存，不再存在第二个“添加供应商”提交动作。
  const addProviderClickOptions = {
    timeout: 30_000,
    timeoutMsg: templateId
      ? "设置页没有出现从模板添加供应商入口"
      : "设置页没有出现添加自定义模型供应商入口",
  };
  await clickTestIdByDom(TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON, addProviderClickOptions);
  await clickTestIdByDom(testId(TID_MODEL_PROVIDER_TEMPLATE_ITEM, templateId ?? "custom"), {
    timeout: 15_000,
    timeoutMsg: templateId
      ? `Provider Template 选择页没有出现 ${templateId}`
      : "Provider Template 选择页没有出现自定义供应商入口",
  });
  if (templateId) {
    let createdProviderId: string | undefined;
    await browser.waitUntil(
      async () => {
        createdProviderId = (await readModelProviders()).find(
          (provider) => !providerIdsBeforeCreate?.has(provider.id),
        )?.id;
        return Boolean(createdProviderId);
      },
      {
        timeout: 15_000,
        timeoutMsg: `选择 ${templateId} 后没有创建新的 Personal Provider 实例`,
      },
    );
    if (!createdProviderId) {
      throw new Error(`选择 ${templateId} 后缺少新 Provider ID`);
    }
    // Template 创建是异步写盘。旧详情卡在切换完成前仍然可编辑，若立即重命名会
    // 错改上一个实例；等待新身份出现后再精确选择新实例。
    await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, `custom:${createdProviderId}`), {
      timeout: 15_000,
      timeoutMsg: `新建的 Template Provider 没有进入导航: ${createdProviderId}`,
    });
  }
  await waitForTestIdByDom("model-provider-actions-button", {
    timeout: 15_000,
    timeoutMsg: "原子创建后没有进入新供应商详情",
  });

  await $('[data-testid="model-provider-actions-button"]').click();
  await clickTestIdByDom(TID_MODEL_PROVIDER_NAME_EDIT_BUTTON);
  await setInputValueByTestIdDom(TID_MODEL_PROVIDER_NAME_INPUT, providerName, {
    timeoutMsg: "新供应商名称输入框没有出现",
  });
  await browser.execute((testId) => {
    const input = document.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
    input?.focus();
    input?.blur();
  }, TID_MODEL_PROVIDER_NAME_INPUT);
  await browser.waitUntil(
    () =>
      browser.execute(
        (expectedName, customNavItemPrefix) => {
          // Provider ID 是稳定身份，重命名只更新 label；不能把展示名拼成导航 key。
          return Array.from(
            document.querySelectorAll<HTMLElement>(`[data-testid^="${customNavItemPrefix}"]`),
          ).some((item) => item.textContent?.trim() === expectedName);
        },
        providerName,
        testId(TID_MODEL_PROVIDER_NAV_ITEM, "custom:"),
      ),
    {
      timeout: 15_000,
      timeoutMsg: `新供应商没有完成原子重命名: ${providerName}`,
    },
  );

  await setInputValueByTestIdDom(TID_MODEL_PROVIDER_BASE_URL_INPUT, baseURL, {
    timeoutMsg: "新供应商 Base URL 输入框没有出现",
  });
  await setInputValueByTestIdDom(TID_MODEL_PROVIDER_API_KEY_INPUT, apiKey, {
    timeoutMsg: "新供应商 API Key 输入框没有出现",
  });

  // API Key 的 blur 才提交连接草稿；旧 helper 用打开格式菜单触发 blur，
  // 保存后的详情重渲染会关闭刚打开的菜单。先提交并确认保存，再执行下一步。
  await browser.execute((testId) => {
    document.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)?.blur();
  }, TID_MODEL_PROVIDER_API_KEY_INPUT);
  await browser.waitUntil(
    async () =>
      (await readModelProviders()).some(
        (provider) =>
          provider.name === providerName &&
          provider.apiKey === apiKey &&
          provider.endpoints.baseURL === baseURL,
      ),
    { timeout: 15_000, timeoutMsg: "新供应商连接字段没有保存完成" },
  );
  if (apiFormat) {
    await clickTestIdByWebDriver(TID_MODEL_PROVIDER_API_FORMAT_TRIGGER, {
      timeout: 15_000,
      timeoutMsg: "新供应商 API 格式下拉没有出现",
    });
    const itemId = testId(TID_MODEL_PROVIDER_API_FORMAT_ITEM, apiFormat);
    await waitForTestIdByDom(itemId, { timeout: 15_000 });
    // Personal overlay 未写 type 时继承 Template，旧 snapshot 的默认协议不是有效配置。
    // 从实际菜单读取选中状态，避免把继承的模板协议误判为目标协议。
    if ((await $(`[data-testid="${itemId}"]`).getAttribute("data-state")) === "checked") {
      await browser.keys("Escape");
    } else {
      await clickTestIdByWebDriver(itemId, {
        timeout: 15_000,
        timeoutMsg: `新供应商 API 格式选项没有出现: ${apiFormat}`,
      });
    }
  }
  if (headers && headers.length > 0) {
    await configureProviderHeaders(providerName, headers);
  }
}

/** 通过设置页逐行添加自定义请求头，并以 blur 提交与落盘结果确认保存完成。 */
async function configureProviderHeaders(
  providerName: string,
  headers: readonly PersonalProviderHeaderInput[],
) {
  for (let index = 0; index < headers.length; index += 1) {
    await clickTestIdByDom(TID_MODEL_PROVIDER_ADD_HEADER_BUTTON, {
      timeout: 15_000,
      timeoutMsg: "新供应商详情没有出现添加自定义请求头入口",
    });
  }
  for (const [index, header] of headers.entries()) {
    await setInputValueByTestIdDom(testId(TID_MODEL_PROVIDER_HEADER_NAME_INPUT, String(index)), header.name, {
      timeoutMsg: `自定义请求头名称输入框没有出现: ${header.name}`,
    });
    await setInputValueByTestIdDom(
      testId(TID_MODEL_PROVIDER_HEADER_VALUE_INPUT, String(index)),
      header.value,
      { timeoutMsg: `自定义请求头值输入框没有出现: ${header.name}` },
    );
  }
  const lastIndex = headers.length - 1;
  await browser.execute((testId) => {
    document.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)?.blur();
  }, testId(TID_MODEL_PROVIDER_HEADER_VALUE_INPUT, String(lastIndex)));
  await browser.waitUntil(
    async () => {
      const provider = (await readModelProviders()).find(
        (candidate) => candidate.name === providerName,
      );
      if (!provider?.headers) return false;
      return headers.every(
        (header) =>
          provider.headers?.[header.name] === header.value ||
          provider.headers?.[header.name.toLowerCase()] === header.value,
      );
    },
    { timeout: 15_000, timeoutMsg: `新供应商自定义请求头没有保存完成: ${providerName}` },
  );
}
