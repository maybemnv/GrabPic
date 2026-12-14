import assert from 'node:assert/strict'

export function stagingCloudflare({ apiOrigin, webOrigin, r2Origin, bucket }) {
  const {
    STAGING_CF_ACCOUNT_ID: account,
    STAGING_CF_READ_TOKEN: token,
    STAGING_CONVEX_ORIGIN: convex,
    STAGING_PROCESSOR_ORIGIN: processor,
    STAGING_PROCESSING_QUEUE: queue,
    STAGING_DEAD_LETTER_QUEUE: deadLetter,
  } = process.env

  assert(
    /^[a-f0-9]{32}$/.test(account ?? '') && token,
    'Supply staging Cloudflare read credentials',
  )
  assert.equal(
    r2Origin,
    'https://' + account + '.r2.cloudflarestorage.com',
    'Staging R2 endpoint must match the verified Cloudflare account',
  )
  assert(
    /^https:\/\/[a-z0-9-]+\.convex\.cloud$/.test(convex ?? '') &&
      convex !== 'https://rare-mole-267.convex.cloud',
    'Supply a dedicated staging Convex origin',
  )
  assert(
    /^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(processor ?? '') &&
      processor !== 'https://grabpic-duo6.onrender.com',
    'Supply a dedicated staging processor origin',
  )
  for (const name of [queue, deadLetter]) {
    assert(
      /^[a-z0-9][a-z0-9-]{0,62}$/.test(name ?? '') &&
        !['grabpic-processing', 'grabpic-processing-dead'].includes(name),
      'Supply dedicated staging queues',
    )
  }
  assert.notEqual(queue, deadLetter, 'Use separate staging processing and dead-letter queues')
  const host = new URL(apiOrigin).hostname.match(/^([a-z0-9-]+)\.([a-z0-9-]+)\.workers\.dev$/)
  assert(host && apiOrigin === 'https://' + host[0], 'Use the staging Worker workers.dev origin')
  const [, worker, subdomain] = host
  const script = '/workers/scripts/' + worker

  async function read(path) {
    const response = await fetch(
      'https://api.cloudflare.com/client/v4/accounts/' + account + path,
      {
        headers: { Authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      },
    )
    assert(response.ok, 'Staging Cloudflare metadata request failed (' + response.status + ')')
    const data = await response.json()
    assert(data.success === true && data.result != null, 'Staging Cloudflare metadata unavailable')
    return data
  }

  async function activeVersion() {
    const { result } = await read(script + '/deployments')
    const versions = result.deployments?.[0]?.versions
    const version = versions?.[0]
    assert(
      versions?.length === 1 &&
        version.percentage === 100 &&
        /^[a-f0-9-]{36}$/.test(version.version_id),
      'Expected one active staging Worker version',
    )
    return version.version_id
  }

  async function list(prefix, perPage = 1000) {
    const params = new URLSearchParams({ prefix, per_page: String(perPage) })
    const { result, result_info: page } = await read('/r2/buckets/' + bucket + '/objects?' + params)
    assert(
      Array.isArray(result) &&
        result.every(({ key }) => typeof key === 'string' && key.startsWith(prefix)),
      'Invalid staging R2 listing',
    )
    return {
      keys: result.map(({ key }) => key),
      truncated: Boolean(page?.is_truncated || page?.cursor),
    }
  }

  return {
    async verify() {
      const [accountDomain, scriptDomain, versionId] = await Promise.all([
        read('/workers/subdomain'),
        read(script + '/subdomain'),
        activeVersion(),
      ])
      assert(
        accountDomain.result.subdomain === subdomain && scriptDomain.result.enabled === true,
        'Staging Worker hostname does not match authenticated Cloudflare metadata',
      )
      const { result: version } = await read(script + '/versions/' + versionId)
      assert(
        version.id === versionId && Array.isArray(version.resources?.bindings),
        'Active staging Worker bindings unavailable',
      )
      const bindings = new Map(version.resources.bindings.map((binding) => [binding.name, binding]))
      const expected = {
        CONVEX_URL: convex,
        R2_BUCKET: bucket,
        R2_ENDPOINT: r2Origin,
        WEB_BASE_URL: webOrigin,
        PROCESSOR_WEBHOOK_URL: processor + '/process',
        PROCESSOR_CANCEL_URL: processor + '/cancel',
        PROCESSOR_EMBEDDING_URL: processor + '/embed',
      }
      for (const [name, value] of Object.entries(expected)) {
        const binding = bindings.get(name)
        assert(
          binding?.type === 'plain_text' && binding.text === value,
          'Staging binding mismatch: ' + name,
        )
      }
      const photos = bindings.get('PHOTOS')
      assert(
        photos?.type === 'r2_bucket' &&
          photos.bucket_name === bucket &&
          (!photos.jurisdiction || photos.jurisdiction === 'default'),
        'Staging binding mismatch: PHOTOS',
      )
      const producer = bindings.get('PROCESSING_QUEUE')
      assert(
        producer?.type === 'queue' && producer.queue_name === queue,
        'Staging binding mismatch: PROCESSING_QUEUE',
      )

      const params = new URLSearchParams([
        ['name', queue],
        ['name', deadLetter],
      ])
      const { result: queues } = await read('/queues?' + params)
      for (const name of [queue, deadLetter]) {
        const resource = queues.find((item) => item.queue_name === name)
        const consumer = resource?.consumers?.[0]
        assert(
          resource?.consumers_total_count === 1 &&
            resource.consumers?.length === 1 &&
            consumer.type === 'worker' &&
            (consumer.script_name ?? consumer.script) === worker &&
            (consumer.dead_letter_queue || '') === (name === queue ? deadLetter : ''),
          'Staging queue consumer or dead-letter binding mismatch',
        )
      }
      await list('events/__acceptance_preflight__/', 1)
      return versionId
    },
    async assertActive(versionId) {
      assert.equal(await activeVersion(), versionId, 'Staging Worker changed during preflight')
    },
    list,
  }
}
