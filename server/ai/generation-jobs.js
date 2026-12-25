'use strict'

const { Notice } = require('../services/plan-service')
const { ModelError } = require('./model-client')

const generationTimeout = 150_000
const resultLifetime = 15 * 60_000
const jobsLimit = 100

function createGenerationJobs(generatePlan) {
  const jobs = new Map()

  function getKey(userId, id) {
    if (typeof id !== 'string' || !/^[a-z0-9]{8,40}$/.test(id)) throw new Notice('生成任务编号无效')
    return userId + ':' + id
  }

  function get(userId, id) {
    const job = jobs.get(getKey(userId, id))
    if (!job || job.expiresAt <= Date.now()) throw new Notice('生成任务已结束，请重新生成')
    return job.result
  }

  function start(userId, input) {
    const key = getKey(userId, input.jobId)
    for (const [id, job] of jobs) {
      if (job.expiresAt <= Date.now()) jobs.delete(id)
    }
    if (jobs.has(key)) return jobs.get(key).result
    if (jobs.size >= jobsLimit || [...jobs.values()].some((job) => job.userId === userId && job.result.status === 'running'))
      throw new ModelError('已有计划正在生成或服务正忙，请稍后重试', 429)

    const job = { userId, result: { status: 'running' }, expiresAt: Infinity }
    jobs.set(key, job)
    Promise.resolve()
      .then(() => generatePlan(userId, input, generationTimeout))
      .then((draft) => {
        job.result = { status: 'completed', draft }
      })
      .catch((error) => {
        const known = error instanceof Notice || error instanceof ModelError
        if (!known) console.error('AI generation job failed', error.name)
        job.result = { status: 'failed', message: known ? error.message : '生成失败，请稍后重试' }
      })
      .finally(() => {
        job.expiresAt = Date.now() + resultLifetime
      })
    return job.result
  }

  return { start, get }
}

module.exports = { createGenerationJobs }
