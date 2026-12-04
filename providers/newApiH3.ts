/// <reference path="../packages/providers/types.d.ts" />

const rules = [
  { type: "input", field: "apiUrl", title: "API 基础地址", value: "https://model.apis.netnic.cn/v1" },
  { type: "input", field: "apiKey", title: "API Key", value: "", props: { type: "password", showPassword: true, autocomplete: "off" } },
] as const;

type H3Context = ProviderContext<ProviderConfig<typeof rules>>;
type H3Request = VideoRequest & {
  referenceOrder?: ({ type: "image" | "video" | "audio"; index: number } | { type: "firstFrame" | "lastFrame" | "text" })[];
};
const waitLimitMs = 30 * 60_000;

function connection(context: H3Context) {
  const apiKey = context.config.apiKey.trim();
  if (!apiKey) throw new Error("请填写 NewAPI API Key");
  const url = new URL(context.config.apiUrl.trim());
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("API 基础地址须为不含凭据、查询参数和片段的 HTTP(S) 地址");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") || "/v1";
  if (url.pathname.endsWith("/videos")) throw new Error("请填写 API 基础地址，例如 https://model.apis.netnic.cn/v1");
  return { apiUrl: url.href.replace(/\/+$/, ""), apiKey };
}

function mediaUrl(input: MediaInput, kind: "image" | "video" | "audio") {
  if (input.type === "url") {
    const url = new URL(input.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("参考素材须使用 HTTP(S) 地址");
    return url.href;
  }
  if (!input.mimeType.startsWith(kind + "/")) throw new Error(`参考素材类型须为 ${kind}`);
  const data = input.type === "binary" ? Buffer.from(input.data).toString("base64") : input.data;
  if (!data.trim()) throw new Error("参考素材不能为空");
  if (data.startsWith("data:")) {
    if (!data.startsWith(`data:${kind}/`)) throw new Error(`参考素材类型须为 ${kind}`);
    return data;
  }
  return `data:${input.mimeType};base64,${data}`;
}

function generationMode(request: H3Request) {
  const images = request.images?.length ?? 0;
  const videos = request.videos?.length ?? 0;
  const audios = request.audios?.length ?? 0;
  const frames = Number(!!request.firstFrame) + Number(!!request.lastFrame);
  if (frames && images + videos + audios) throw new Error("首尾帧与参考素材不能混用，请选择一种生成方式");
  if (request.lastFrame && !request.firstFrame) throw new Error("FL2VA 需要首帧，尾帧可选");
  if (!frames && !images && !videos) throw new Error("请添加参考图片/视频，或指定首帧；当前 H3 渠道不使用纯文本 t2va");
  if (images > 9 || videos > 3 || audios > 3 || images + videos + audios + frames > 12) {
    throw new Error("参考素材超限：图片最多 9 张，视频和音频各 3 个，合计最多 12 个");
  }
  // 普通图片始终是参考图；只有明确的 firstFrame/lastFrame 字段才表示 FL2VA。
  return frames ? "FL2VA" : "ref2va";
}

function promptText(request: H3Request) {
  const prompt = request.prompt.trim();
  if (!prompt || prompt.length > 7000) throw new Error("H3 提示词须为 1–7000 个字符");
  return prompt.replace(/\{\{ref (\d+)\}\}/g, (marker, number: string) => {
    const reference = request.referenceOrder?.[Number(number) - 1];
    if (!reference) throw new Error(`引用标记 ${marker} 缺少素材映射`);
    if (reference.type === "text") return `参考 ${number}`;
    if (reference.type === "firstFrame" || reference.type === "lastFrame") {
      if (!request[reference.type]) throw new Error(`引用标记 ${marker} 对应的首尾帧未提交`);
      return reference.type === "firstFrame" ? "首帧" : "尾帧";
    }
    if (!("index" in reference)) throw new Error(`引用标记 ${marker} 的素材类型无效`);
    const inputs = { image: request.images, video: request.videos, audio: request.audios };
    if (!Number.isSafeInteger(reference.index) || reference.index < 0 || !inputs[reference.type]?.[reference.index]) {
      throw new Error(`引用标记 ${marker} 对应的素材未提交`);
    }
    return `${{ image: "图片", video: "视频", audio: "音频" }[reference.type]}${reference.index + 1}`;
  });
}

function requestBody(request: H3Request) {
  if (request.model !== "MiniMax-H3") throw new Error("当前供应商只支持 MiniMax-H3");
  const mode = generationMode(request);
  const duration = request.duration ?? 5;
  if (!Number.isInteger(duration) || duration < 4 || duration > 15) throw new Error("H3 时长须为 4–15 整数秒");
  const resolution = request.resolution?.trim().toUpperCase() || "768P";
  if (!["768P", "2K"].includes(resolution)) throw new Error("H3 分辨率只支持 768P 或 2K");
  const prompt = promptText(request);
  const content: Record<string, unknown>[] = [{ type: "text", text: prompt }];
  if (mode === "FL2VA") {
    if (request.firstFrame) content.push({ type: "image_url", role: "first_frame", image_url: { url: mediaUrl(request.firstFrame, "image") } });
    if (request.lastFrame) content.push({ type: "image_url", role: "last_frame", image_url: { url: mediaUrl(request.lastFrame, "image") } });
  } else {
    for (const [kind, inputs] of [["image", request.images], ["video", request.videos], ["audio", request.audios]] as const) {
      for (const input of inputs ?? []) content.push({ type: kind + "_url", role: "reference_" + kind, [kind + "_url"]: { url: mediaUrl(input, kind) } });
    }
  }
  const metadata: Record<string, unknown> = { content };
  if (mode === "ref2va") {
    const ratio = request.ratio || "16:9";
    if (!["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].includes(ratio)) throw new Error("H3 画幅不受支持");
    metadata.ratio = ratio;
  }
  // NewAPI 按素材角色识别任务；FL2VA 省略画幅，由首帧确定 adaptive。
  return { model: request.model, prompt, seconds: String(duration), size: resolution, metadata };
}

async function requestJson(context: H3Context, apiUrl: string, apiKey: string, signal: AbortSignal, path: string, body?: object) {
  const response = await context.tool.fetch(apiUrl + path, {
    method: body ? "POST" : "GET", signal,
    headers: { Authorization: `Bearer ${apiKey}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(context.tool.errorMessage(data) || `NewAPI 请求失败（HTTP ${response.status}）`);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("NewAPI 返回了无效的任务响应");
  return data as Record<string, unknown>;
}

async function wait(context: H3Context, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 5000);
    signal.addEventListener("abort", abort, { once: true });
  });
  context.signal?.throwIfAborted();
}

async function downloadVideo(context: H3Context, apiUrl: string, apiKey: string, taskId: string, signal: AbortSignal): Promise<MediaAsset[]> {
  const response = await context.tool.fetch(`${apiUrl}/videos/${encodeURIComponent(taskId)}/content`, { headers: { Authorization: `Bearer ${apiKey}` }, signal });
  if (!response.ok) throw new Error(`下载视频失败（HTTP ${response.status}）`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("视频文件为空");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 100 * 1024 * 1024) throw new Error("生成视频不能超过 100 MB");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  if (!size) throw new Error("视频文件为空");
  return [{ mediaType: "video", type: "binary", data: Buffer.concat(chunks, size), mimeType: "video/mp4" }];
}

async function pollVideo(context: H3Context, apiUrl: string, apiKey: string, taskId: string): Promise<MediaAsset[]> {
  const signal = AbortSignal.any([AbortSignal.timeout(waitLimitMs), ...(context.signal ? [context.signal] : [])]);
  while (true) {
    const data = await requestJson(context, apiUrl, apiKey, signal, `/videos/${encodeURIComponent(taskId)}`);
    const status = String(data.status ?? "").toLowerCase();
    if (["completed", "succeeded", "success"].includes(status)) return downloadVideo(context, apiUrl, apiKey, taskId, signal);
    if (["failed", "failure", "cancelled", "canceled", "expired"].includes(status)) {
      throw Object.assign(new Error(context.tool.errorMessage(data) || `视频任务已结束：${status}`), { code: "MEDIA_TASK_FAILED" });
    }
    if (!["queued", "pending", "running", "in_progress", "processing"].includes(status)) throw new Error(`NewAPI 返回了未知任务状态：${status}`);
    await wait(context, signal);
  }
}

export default {
  id: "newApiH3",
  label: "NewAPI · MiniMax H3（自动识别素材）",
  version: "1.0.0",
  readme: "根据实际请求自动识别：普通参考图片/视频/音频使用 ref2va；明确的首帧和可选尾帧使用 FL2VA。普通图片不会因为数量为两张就变成首尾帧。无素材、仅音频或两类模式混用时会提示修正。API 地址默认指向光子芯云 NewAPI；模型生成能力仍取决于上游对应节点配置。",
  rules,
  models: [{
    id: "MiniMax-H3", label: "MiniMax H3", type: "video", audio: true,
    mode: [["imageReference:9", "videoReference:3", "audioReference:3"], "endFrameOptional"],
    durationResolutionMap: [{ duration: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], resolution: ["768P", "2K"], ratio: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] }],
  }],
  async generateVideo(request: H3Request): Promise<MediaAsset[]> {
    const body = requestBody(request);
    const { apiUrl, apiKey } = connection(this);
    const signal = AbortSignal.any([AbortSignal.timeout(90_000), ...(this.signal ? [this.signal] : [])]);
    const data = await requestJson(this, apiUrl, apiKey, signal, "/videos", body);
    const taskId = data.id ?? data.task_id;
    if (typeof taskId !== "string" || !taskId) throw new Error("NewAPI 提交未返回任务 ID，请先核对任务记录，避免重复提交");
    await this.saveTaskData?.({ kind: "video", taskId, model: request.model, apiUrlHash: String(this.tool.hash(apiUrl)) });
    return pollVideo(this, apiUrl, apiKey, taskId);
  },
  async resumeTask(data: ProviderTaskData): Promise<MediaAsset[]> {
    const { apiUrl, apiKey } = connection(this);
    if (data.kind !== "video" || data.model !== "MiniMax-H3" || typeof data.taskId !== "string" || !data.taskId
      || data.apiUrlHash !== String(this.tool.hash(apiUrl))) throw new Error("任务恢复信息无效或 API 地址已变更");
    return pollVideo(this, apiUrl, apiKey, data.taskId);
  },
} satisfies ProviderDefinition<typeof rules>;
