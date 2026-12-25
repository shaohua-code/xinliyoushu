'use strict'

const { ProxyAgent } = require('undici')

class ModelError extends Error {
  constructor(message, status = 502, retryWithBackup = false, retryWithProvider = retryWithBackup) {
    super(message)
    this.status = status
    this.retryWithBackup = retryWithBackup
    this.retryWithProvider = retryWithProvider
  }
}
// 模型返回的内容无法使用：空输出、不是合法 JSON，或者没有通过校验，调用方可以带着提示重试
class OutputError extends ModelError {}
// 推理过程也计入输出上限，触顶时输出会被截断
const truncated = 'AI 输出超出长度上限，请重试或简化描述'

function configureModel(env) {
  const baseUrl = env.AI_BASE_URL?.trim()
  const model = env.AI_MODEL?.trim()
  const apiKey = env.AI_API_KEY?.trim()
  if (!baseUrl && !model && !apiKey) return null
  if (!baseUrl || !model) throw Error('请同时设置 AI_BASE_URL 和 AI_MODEL')

  const url = new URL(baseUrl)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash)
    throw Error('AI_BASE_URL 请使用 HTTPS，或本机模型的 HTTP 地址')
  const pathname = url.pathname.replace(/\/+$/, '')
  const responses = pathname.endsWith('/responses')
  url.pathname = responses || pathname.endsWith('/chat/completions') ? pathname : pathname + '/chat/completions'

  const tokenField = env.AI_TOKEN_FIELD || 'max_tokens'
  if (!['max_tokens', 'max_completion_tokens'].includes(tokenField))
    throw Error('AI_TOKEN_FIELD 请使用 max_tokens 或 max_completion_tokens')
  const fallbackModel = env.AI_FALLBACK_MODEL?.trim()
  const proxyUrl = env.AI_PROXY_URL?.trim()
  if (proxyUrl && !/^https?:\/\//i.test(proxyUrl)) throw Error('AI_PROXY_URL 请填写 HTTP 或 HTTPS 代理地址')
  const deepseekKey = env.AI_DEEPSEEK_API_KEY?.trim()
  const dispatcher = proxyUrl && (!local || deepseekKey) ? new ProxyAgent(proxyUrl) : undefined
  return {
    url, model, apiKey, responses, tokenField,
    dispatcher: local ? undefined : dispatcher,
    effort: env.AI_REASONING_EFFORT?.trim(),
    fallbackModel: fallbackModel === model ? '' : fallbackModel,
    jsonMode: env.AI_JSON_MODE !== '0',
    stream: env.AI_STREAM !== '0',
    search: responses && !local && env.AI_WEB_SEARCH !== '0',
    disableThinking: env.AI_DISABLE_THINKING === '1',
    deepseek: deepseekKey ? {
      url: new URL('https://api.deepseek.com/chat/completions'),
      model: env.AI_DEEPSEEK_MODEL?.trim() || 'deepseek-flash',
      apiKey: deepseekKey,
      dispatcher,
      tokenField: 'max_tokens',
      effort: 'none',
      jsonMode: true,
      stream: env.AI_STREAM !== '0',
    } : null,
  }
}

function requestBody(config, model, messages) {
  if (config.responses) return {
    model,
    input: messages,
    stream: false,
    store: false,
    max_output_tokens: 16384,
    ...(config.effort && { reasoning: { effort: config.effort } }),
    ...(config.jsonMode && { text: { format: { type: 'json_object' } } }),
  }
  return {
    model,
    messages,
    stream: false,
    [config.tokenField]: 16384,
    ...(config.jsonMode && { response_format: { type: 'json_object' } }),
    ...(config.effort && { reasoning_effort: config.effort }),
    ...(config.disableThinking && { enable_thinking: false }),
  }
}

function responseText(result) {
  const output = Array.isArray(result?.output) ? result.output : []
  const parts = output.flatMap((item) =>
    item?.type === 'message' && Array.isArray(item.content) ? item.content : [],
  )
  if (parts.some((part) => part?.type === 'refusal') || result?.incomplete_details?.reason === 'content_filter')
    throw new ModelError('AI 无法处理这段描述，请调整后重试')
  if (result?.status === 'incomplete')
    throw new ModelError(result.incomplete_details?.reason === 'max_output_tokens' ? truncated : 'AI 输出未完成，请稍后重试')
  if (result?.status && result.status !== 'completed')
    throw new ModelError('AI 没有完成本次生成，请稍后重试')
  const text = parts.filter((part) => part?.type === 'output_text' && typeof part.text === 'string')
    .map((part) => part.text).join('')
  return text || result?.output_text
}

// 只读取公开的回答和工具事件。模型可能在搜索前发一段说明，按消息 ID 分开处理。
async function readStream(response, report) {
  const decoder = new TextDecoder()
  let buffer = ''
  let answer = ''
  let messageId
  let finished = false
  const searches = new Set()
  function consume(block) {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart()).join('\n')
    if (!data) return
    if (data === '[DONE]') {
      finished = true
      return
    }
    const event = JSON.parse(data)
    const choice = event.choices?.[0]
    if (event.error || event.type === 'response.failed' || event.type === 'error') {
      const code = event.error?.code || event.response?.error?.code || event.code
      if (code === 'rate_limit_exceeded' || code === 'insufficient_quota')
        throw new ModelError('AI 服务请求过多或额度不足，请稍后重试', 429, false, true)
      throw new ModelError('AI 服务未完成生成，请稍后重试', 502, true)
    }
    if (event.type === 'response.created') report?.({ type: 'accepted' })
    if (choice?.finish_reason === 'length') throw new ModelError(truncated)
    if (choice?.finish_reason === 'content_filter' || choice?.delta?.refusal || event.type === 'response.refusal.delta')
      throw new ModelError('AI 无法处理这段描述，请调整后重试')
    if (event.type === 'response.incomplete') responseText(event.response)
    if (event.type === 'response.web_search_call.in_progress') report?.({ type: 'searching' })
    if (event.type === 'response.web_search_call.completed') searches.add(event.item_id)
    if (event.type === 'response.output_item.done' && event.item?.type === 'web_search_call') {
      const item = event.item
      const query = item.action?.query || item.action?.queries?.[0]
      if (item.status === 'completed' || searches.has(item.id)) {
        searches.delete(item.id)
        report?.({ type: 'searched', query: typeof query === 'string' ? query.slice(0, 96) : '' })
      }
    }
    const delta = event.type === 'response.output_text.delta' ? event.delta : choice?.delta?.content
    if (typeof delta === 'string') {
      if (messageId && event.item_id && messageId !== event.item_id) answer = ''
      messageId = event.item_id
      answer += delta
      if (answer.length > 180000) throw new ModelError(truncated)
      report?.({ type: 'text', text: answer })
    }
    if (choice?.finish_reason === 'stop') finished = true
    if (event.type === 'response.completed') {
      const result = event.response
      const messages = (result?.output || []).filter((item) => item.type === 'message')
      const final = messages.at(-1)
      answer = responseText(final ? { ...result, output: [final] } : result) || answer
      finished = true
    }
  }
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    const blocks = buffer.split(/\r?\n\r?\n/)
    buffer = blocks.pop()
    for (const block of blocks) consume(block)
    if (finished) break
  }
  if (!finished) consume(buffer + decoder.decode())
  if (!finished) throw new ModelError('AI 输出中断，请重试这一步', 502, true)
  for (const id of searches) report?.({ type: 'searched', query: '' })
  return answer
}

function withoutSearch(messages) {
  const [system, ...rest] = messages
  if (system?.role !== 'system') return messages
  return [{ ...system, content: system.content + '\n本次无法联网搜索，未核实的信息标为待核实。' }, ...rest]
}

async function requestModel(config, model, messages, fetchImpl, signal, report) {
  let phase = 'connect'
  try {
    const body = requestBody(config, model, messages)
    body.stream = !!report && config.stream
    if (report && config.search) body.tools = [{ type: 'web_search' }]
    const send = () => fetchImpl(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey && { Authorization: 'Bearer ' + config.apiKey }),
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal,
      ...(config.dispatcher && { dispatcher: config.dispatcher }),
    })
    let response = await send()
    if ([400, 422].includes(response.status) && body.tools) {
      await response.body?.cancel()
      delete body.tools
      body.input = withoutSearch(messages)
      report({ type: 'searchUnavailable' })
      response = await send()
    }
    if ([400, 422].includes(response.status) && body.stream) {
      await response.body?.cancel()
      body.stream = false
      report({ type: 'buffered' })
      response = await send()
    }
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401 || response.status === 403)
        throw new ModelError('AI 服务鉴权失败，请检查后端模型配置', 502, false, true)
      if (response.status === 402 || response.status === 429)
        throw new ModelError('AI 服务请求过多或额度不足，请稍后重试', 502, false, true)
      if (response.status === 408)
        throw new ModelError('AI 生成超时，请稍后重试', 504, false, true)
      const retryWithBackup = response.status === 404 || response.status >= 500
      throw new ModelError('AI 服务暂时不可用，请检查模型名称或稍后重试', 502, retryWithBackup)
    }
    phase = 'read'
    const streamed = response.headers?.get('content-type')?.includes('text/event-stream')
    const result = streamed ? null : await response.json()
    const choice = result?.choices?.[0]
    if (choice?.finish_reason === 'length') throw new ModelError(truncated)
    if (choice?.message?.refusal || choice?.finish_reason === 'content_filter')
      throw new ModelError('AI 无法处理这段描述，请调整后重试')
    const raw = streamed ? await readStream(response, report)
      : config.responses ? responseText(result) : choice?.message?.content
    const content = typeof raw === 'string' ? raw.trim() : ''
    if (!content) throw new OutputError('AI 没有返回计划草稿，请调整描述后重试')
    const fenced = content.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
    return JSON.parse(fenced ? fenced[1] : content)
  } catch (error) {
    if (error instanceof ModelError) throw error
    if (error.name === 'TimeoutError' || error.name === 'AbortError')
      throw new ModelError('AI 生成超时，请稍后重试', 504, false, true)
    if (error instanceof SyntaxError) throw new OutputError('AI 返回的格式有误，请重新生成')
    const code = error.cause?.code || error.code || error.name
    console.warn('AI gateway transport error', { model, phase, code })
    const message = phase === 'read' ? 'AI 输出中断，请重试这一步' : '无法连接 AI 网关，请检查后端网络后重试'
    throw new ModelError(message, 502, true)
  }
}

async function completeGateway(config, messages, fetchImpl, signal, report) {
  try {
    return await requestModel(config, config.model, messages, fetchImpl, signal, report)
  } catch (error) {
    if (!config.fallbackModel || !error.retryWithBackup || signal.aborted) throw error
    report?.({ type: 'backup' })
    return requestModel(config, config.fallbackModel, messages, fetchImpl, signal, report)
  }
}

async function complete(config, messages, fetchImpl, timeout = 45000, report) {
  const signal = AbortSignal.timeout(timeout)
  const { deepseek } = config
  if (!deepseek) return completeGateway(config, messages, fetchImpl, signal, report)

  const reserved = Math.min(60_000, Math.floor(timeout / 3))
  const gatewaySignal = AbortSignal.timeout(timeout - reserved)
  try {
    return await completeGateway(config, messages, fetchImpl, gatewaySignal, report)
  } catch (error) {
    if (!error.retryWithProvider || signal.aborted) throw error
    report?.({ type: 'backup' })
    if (config.search && report) {
      report({ type: 'searchUnavailable' })
      messages = withoutSearch(messages)
    }
    return requestModel(deepseek, deepseek.model, messages, fetchImpl, signal, report)
  }
}

module.exports = { ModelError, OutputError, configureModel, complete }
