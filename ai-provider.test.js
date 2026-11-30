const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { getAIStatus, getOwnerAIConfig, listProviders, buildPlaylistPlan } = require('./ai-provider');
const { server } = require('./server');

const AI_ENV_KEYS = [
  'AI_PROVIDER', 'AI_MODEL', 'AI_HTTP_RETRY_MS', 'OPENAI_COMPATIBLE_API_KEY', 'OPENAI_COMPATIBLE_MODEL',
  'OPENAI_COMPATIBLE_BASE_URL', 'OPENAI_COMPATIBLE_JSON',
  ...listProviders().flatMap(item => [item.keyEnv, item.modelEnv, item.baseUrlEnv, `${item.id.toUpperCase()}_JSON_MODE`])
];

function withEnv(values, fn) {
  const previous = new Map(AI_ENV_KEYS.map(key => [key, process.env[key]]));
  for (const key of AI_ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values || {})) {
    if (value === undefined || value === null) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

const sampleTracks = [
  { videoId: 'a1', title: 'Last Last', artist: 'Burna Boy', duration: '2:53' },
  { videoId: 'a2', title: 'Soundgasm', artist: 'Rema', duration: '3:24' }
];

function samplePlan() {
  return {
    summary: 'Two afrobeats tracks.',
    tracks: sampleTracks.map(track => ({
      videoId: track.videoId,
      genre: 'Afrobeats',
      emotion: 'Chill',
      language: 'English',
      country: 'Nigeria',
      confidence: 'high',
      reason: 'Title and artist metadata.'
    })),
    playlists: [{
      name: 'Afrobeats',
      category: 'genre',
      description: 'Afrobeats pair',
      reason: 'Same vibe family.',
      confidence: 'high',
      trackIds: sampleTracks.map(track => track.videoId)
    }],
    reviewNotes: []
  };
}

function providerPayload(adapter, plan) {
  const json = JSON.stringify(plan);
  if (adapter === 'responses') {
    return {
      status: 'completed',
      output_text: json,
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: json }] }]
    };
  }
  if (adapter === 'anthropic') return { content: [{ type: 'text', text: json }] };
  if (adapter === 'gemini') return { candidates: [{ content: { parts: [{ text: json }] } }] };
  return { choices: [{ message: { role: 'assistant', content: json } }] };
}

async function withFetch(handler, fn, passThroughPrefix = '') {
  const original = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    const target = String(url);
    if (passThroughPrefix && target.startsWith(passThroughPrefix)) return original(url, options);
    calls.push({ url: target, options });
    return handler(target, options, calls);
  };
  try { return await fn(calls); }
  finally { global.fetch = original; }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

describe('owner-selected AI providers', { concurrency: false }, () => {
test('default provider is xAI Grok grok-4.7 and public status does not name it', async () => {
  await withEnv({}, () => {
    const owner = getOwnerAIConfig();
    assert.equal(owner.id, 'xai');
    assert.equal(owner.model, 'grok-4.7');
    assert.equal(owner.endpoint, 'https://api.x.ai/v1/responses');
    assert.equal(owner.configured, false);
    assert.match(owner.fallbackReason, /XAI_API_KEY/);
    const status = getAIStatus();
    assert.equal(status.configured, true);
    assert.equal(status.builtInReady, true);
    assert.equal(status.llmConfigured, false);
    assert.equal(status.mode, 'smart-rules');
    assert.equal(status.provider, 'Built-in Smart Engine');
    assert.equal(JSON.stringify(status).includes('xai'), false);
    assert.equal(JSON.stringify(status).includes('grok'), false);
    assert.equal(Object.hasOwn(status, 'key'), false);
    assert.equal(Object.hasOwn(status, 'baseUrl'), false);
  });
});

test('XAI_MODEL overrides AI_MODEL and the default', async () => {
  await withEnv({ AI_PROVIDER: 'xai', XAI_API_KEY: 'sk-owner', AI_MODEL: 'gpt-6.2-astra', XAI_MODEL: 'grok-4' }, () => {
    const owner = getOwnerAIConfig();
    assert.equal(owner.model, 'grok-4');
    assert.equal(owner.modelSource, 'XAI_MODEL');
    assert.equal(owner.configured, true);
    assert.equal(owner.keyPresent, true);
  });
});

test('AI_MODEL is used when the provider model env is unset', async () => {
  await withEnv({ AI_PROVIDER: 'XAI', XAI_API_KEY: 'sk-owner', AI_MODEL: 'grok-4.7-custom' }, () => {
    const owner = getOwnerAIConfig();
    assert.equal(owner.id, 'xai');
    assert.equal(owner.model, 'grok-4.7-custom');
    assert.equal(owner.modelSource, 'AI_MODEL');
  });
});

test('missing key and an unknown provider fall back to Smart Rules without calling the network', async () => {
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args.map(String).join(' '));
  try {
    await withFetch(async () => {
      throw new Error('network should not be called');
    }, async () => {
      await withEnv({ AI_PROVIDER: 'xai' }, async () => {
        const plan = await buildPlaylistPlan(sampleTracks, '', 'Afrobeats', {
          provider: 'openai',
          model: 'gpt-6.2-astra',
          apiKey: 'sk-attacker',
          baseUrl: 'https://evil.example/v1'
        });
        assert.equal(plan.engine, 'built-in-rules');
        assert.equal(plan.llmFallback, true);
      });
      await withEnv({ AI_PROVIDER: 'not-a-provider', XAI_API_KEY: 'sk-owner' }, async () => {
        const plan = await buildPlaylistPlan(sampleTracks, '', 'Afrobeats', { mode: 'ai' });
        assert.equal(plan.engine, 'built-in-rules');
      });
    });
  } finally {
    console.error = original;
  }
  assert.match(logs.join('\n'), /XAI_API_KEY/);
  assert.match(logs.join('\n'), /not supported/);
  assert.equal(logs.join('\n').includes('sk-owner'), false);
  assert.equal(logs.join('\n').includes('sk-attacker'), false);
});

test('a failed provider call falls back to Smart Rules', async () => {
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args.map(String).join(' '));
  try {
    await withEnv({ AI_PROVIDER: 'xai', XAI_API_KEY: 'sk-owner-secret', AI_HTTP_RETRY_MS: '0' }, async () => {
      await withFetch(async () => jsonResponse({ error: { message: 'upstream down sk-owner-secret' } }, 500), async (calls) => {
        const plan = await buildPlaylistPlan(sampleTracks, '', 'Afrobeats', { provider: 'deepseek', model: 'deepseek-flash' });
        assert.equal(plan.engine, 'built-in-rules');
        assert.equal(plan.llmFallback, true);
        assert.equal(calls.length, 3);
        assert.equal(calls.every(call => call.url === 'https://api.x.ai/v1/responses'), true);
      });
    });
  } finally {
    console.error = original;
  }
  const text = logs.join('\n');
  assert.match(text, /Falling back to built-in Smart Rules/);
  assert.equal(text.includes('sk-owner-secret'), false);
  assert.match(text, /\[redacted\]/);
});

test('xAI request uses the Responses API, owner key, and JSON schema', async () => {
  await withEnv({
    AI_PROVIDER: 'xai',
    XAI_API_KEY: 'sk-owner',
    XAI_BASE_URL: 'https://api.x.ai/v1/'
  }, async () => {
    await withFetch(async () => jsonResponse(providerPayload('responses', samplePlan())), async (calls) => {
      const plan = await buildPlaylistPlan(sampleTracks, 'keep afrobeats together', 'Night', {
        provider: 'openai',
        model: 'gpt-6.2-astra',
        apiKey: 'sk-attacker'
      });
      assert.equal(plan.engine, 'hybrid-llm+rules');
      assert.equal(plan.llmFallback, false);
      assert.equal(calls.length, 1);
      const body = JSON.parse(calls[0].options.body);
      assert.equal(calls[0].url, 'https://api.x.ai/v1/responses');
      assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-owner');
      assert.equal(body.model, 'grok-4.7');
      assert.equal(body.input[0].role, 'system');
      assert.equal(body.input[1].role, 'user');
      assert.equal(body.text.format.type, 'json_schema');
      assert.equal(body.text.format.strict, true);
      assert.equal(body.text.format.name, 'playlist_sorting_plan');
      assert.equal(body.messages, undefined);
      assert.equal(String(calls[0].options.body).includes('sk-attacker'), false);
    });
    const status = getAIStatus();
    assert.equal(status.llmConfigured, true);
    assert.equal(status.mode, 'hybrid');
    assert.equal(status.provider, 'Hybrid sorting');
    assert.equal(status.model, 'guardrails');
    assert.equal(JSON.stringify(status).includes('grok-4.7'), false);
    assert.equal(JSON.stringify(status).includes('sk-owner'), false);
  });
});

test('each configured provider posts to its own endpoint and JSON mode', async () => {
  const cases = [
    { id: 'openai', key: 'OPENAI_API_KEY', adapter: 'responses', url: 'https://api.openai.com/v1/responses', model: 'gpt-6.2-astra', schema: 'responses' },
    { id: 'anthropic', key: 'ANTHROPIC_API_KEY', adapter: 'anthropic', url: 'https://api.anthropic.com/v1/messages', model: 'claude-haiku-5-5' },
    { id: 'gemini', key: 'GEMINI_API_KEY', adapter: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent', model: 'gemini-4-hydrogen' },
    { id: 'mistral', key: 'MISTRAL_API_KEY', adapter: 'chat', url: 'https://api.mistral.ai/v1/chat/completions', model: 'mistral-large-4-0', format: 'json_schema' },
    { id: 'deepseek', key: 'DEEPSEEK_API_KEY', adapter: 'chat', url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash', format: 'json_object', thinking: 'disabled' },
    { id: 'qwen', key: 'QWEN_API_KEY', adapter: 'chat', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen4-max', format: 'json_object' },
    { id: 'moonshot', key: 'MOONSHOT_API_KEY', adapter: 'chat', url: 'https://api.moonshot.ai/v1/chat/completions', model: 'kimi-k3.1-pro', format: 'json_object' },
    { id: 'zhipu', key: 'ZHIPU_API_KEY', adapter: 'chat', url: 'https://api.z.ai/api/paas/v4/chat/completions', model: 'glm-5.3', format: 'json_object' },
    { id: 'doubao', key: 'DOUBAO_API_KEY', adapter: 'chat', url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', model: 'doubao-seed-2-1-pro-260915', format: 'json_schema' },
    { id: 'minimax', key: 'MINIMAX_API_KEY', adapter: 'chat', url: 'https://api.minimax.io/v1/chat/completions', model: 'MiniMax-M3.1-Flash', format: null, reasoningSplit: true },
    { id: 'groq', key: 'GROQ_API_KEY', adapter: 'chat', url: 'https://api.groq.com/openai/v1/chat/completions', model: 'llama-test', modelEnv: 'GROQ_MODEL', format: 'json_object' },
    { id: 'ollama', adapter: 'chat', url: 'http://127.0.0.1:11434/v1/chat/completions', model: 'llama-local', modelEnv: 'OLLAMA_MODEL', format: 'json_object', dummy: 'ollama' }
  ];
  for (const item of cases) {
    const env = { AI_PROVIDER: item.id, AI_HTTP_RETRY_MS: '0' };
    if (item.key) env[item.key] = 'provider-key';
    if (item.modelEnv) env[item.modelEnv] = item.model;
    await withEnv(env, async () => {
      const owner = getOwnerAIConfig();
      assert.equal(owner.configured, true, item.id);
      assert.equal(owner.model, item.model, item.id);
      assert.equal(owner.endpoint, item.url, item.id);
      await withFetch(async () => jsonResponse(providerPayload(item.adapter, samplePlan())), async (calls) => {
        const plan = await buildPlaylistPlan(sampleTracks, '', 'Mix', { provider: 'xai', model: 'grok-4.7', apiKey: 'sk-nope' });
        assert.equal(plan.engine, 'hybrid-llm+rules', item.id);
        assert.equal(calls.length, 1, item.id);
        assert.equal(calls[0].url, item.url, item.id);
        const body = JSON.parse(calls[0].options.body);
        if (item.adapter !== 'gemini') assert.equal(body.model, item.model, item.id);
        const headers = calls[0].options.headers;
        if (item.adapter === 'anthropic') {
          assert.equal(headers['x-api-key'], 'provider-key');
          assert.equal(headers['anthropic-version'], '2026-10-21');
          assert.equal(body.output_config.format.type, 'json_schema');
        } else if (item.adapter === 'gemini') {
          assert.equal(headers['x-goog-api-key'], 'provider-key');
          assert.equal(body.generationConfig.responseMimeType, 'application/json');
          assert.equal(body.generationConfig.responseSchema.type, 'object');
        } else if (item.adapter === 'responses') {
          assert.equal(headers.Authorization, 'Bearer provider-key');
          assert.equal(body.text.format.type, 'json_schema');
        } else {
          assert.equal(headers.Authorization, `Bearer ${item.dummy || 'provider-key'}`, item.id);
          if (item.format) assert.equal(body.response_format.type, item.format, item.id);
          else assert.equal(body.response_format, undefined, item.id);
          if (item.thinking) assert.equal(body.thinking.type, item.thinking);
          if (item.reasoningSplit) assert.equal(body.reasoning_split, true);
          if (item.format === 'json_object' || item.format === null) assert.match(body.messages[0].content, /JSON/);
        }
        assert.equal(String(calls[0].options.body).includes('sk-nope'), false, item.id);
      });
    });
  }
});

test('regional base URL overrides are honored and unsafe URLs are rejected', async () => {
  await withEnv({
    AI_PROVIDER: 'qwen',
    QWEN_API_KEY: 'dash-key',
    QWEN_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    QWEN_JSON_MODE: 'json_schema'
  }, async () => {
    const owner = getOwnerAIConfig();
    assert.equal(owner.endpoint, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
    assert.equal(owner.jsonMode, 'json_schema');
  });
  await withEnv({
    AI_PROVIDER: 'doubao',
    DOUBAO_API_KEY: 'ark-key',
    DOUBAO_BASE_URL: 'https://ark.ap-southeast.bytepluses.com/api/v3',
    DOUBAO_MODEL: 'dola-seed-2-1-turbo-260628'
  }, () => {
    const owner = getOwnerAIConfig();
    assert.equal(owner.model, 'dola-seed-2-1-turbo-260628');
    assert.equal(owner.endpoint, 'https://ark.ap-southeast.bytepluses.com/api/v3/chat/completions');
  });
  await withEnv({
    AI_PROVIDER: 'zhipu',
    ZHIPU_API_KEY: 'glm-key',
    ZHIPU_BASE_URL: 'https://open.bigmodel.cn/api/paas/v4'
  }, () => {
    assert.equal(getOwnerAIConfig().endpoint, 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
  });
  await withEnv({
    AI_PROVIDER: 'moonshot',
    MOONSHOT_API_KEY: 'kimi-key',
    MOONSHOT_BASE_URL: 'https://api.moonshot.cn/v1'
  }, () => {
    assert.equal(getOwnerAIConfig().endpoint, 'https://api.moonshot.cn/v1/chat/completions');
  });
  await withEnv({ AI_PROVIDER: 'xai', XAI_API_KEY: 'sk-owner', XAI_BASE_URL: 'http://evil.example/v1' }, () => {
    const owner = getOwnerAIConfig();
    assert.equal(owner.configured, false);
    assert.match(owner.fallbackReason, /not an allowed/);
  });
  await withEnv({ AI_PROVIDER: 'compatible' }, () => {
    assert.equal(getOwnerAIConfig().configured, false);
  });
  await withEnv({
    AI_PROVIDER: 'compatible',
    OPENAI_COMPATIBLE_API_KEY: 'local-key',
    OPENAI_COMPATIBLE_MODEL: 'local-model',
    OPENAI_COMPATIBLE_BASE_URL: 'http://127.0.0.1:1234/v1'
  }, () => {
    assert.equal(getOwnerAIConfig().endpoint, 'http://127.0.0.1:1234/v1/chat/completions');
  });
  await withEnv({ AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'or-key', OPENROUTER_MODEL: 'vendor/model' }, () => {
    assert.equal(getOwnerAIConfig().endpoint, 'https://openrouter.ai/api/v1/chat/completions');
  });
  await withEnv({ AI_PROVIDER: 'lmstudio', LMSTUDIO_MODEL: 'local-model' }, () => {
    const owner = getOwnerAIConfig();
    assert.equal(owner.configured, true);
    assert.equal(owner.keyPresent, false);
    assert.equal(owner.endpoint, 'http://127.0.0.1:1234/v1/chat/completions');
  });
  await withEnv({ AI_PROVIDER: 'minimax', MINIMAX_API_KEY: 'mm-key', MINIMAX_BASE_URL: 'https://api.minimaxi.com/v1' }, () => {
    assert.equal(getOwnerAIConfig().endpoint, 'https://api.minimaxi.com/v1/chat/completions');
  });
});

test('responses output is read from output items when output_text is absent', async () => {
  const plan = samplePlan();
  await withEnv({ AI_PROVIDER: 'xai', XAI_API_KEY: 'sk-owner' }, async () => {
    await withFetch(async () => jsonResponse({
      status: 'completed',
      output: [
        { type: 'reasoning', content: [{ type: 'text', text: 'thinking' }] },
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(plan) }] }
      ]
    }), async () => {
      const result = await buildPlaylistPlan(sampleTracks, '', 'Night');
      assert.equal(result.engine, 'hybrid-llm+rules');
      assert.equal(result.tracks.length, 2);
    });
  });
});

test('invalid model JSON falls back to Smart Rules', async () => {
  await withEnv({ AI_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: 'ds-key', AI_HTTP_RETRY_MS: '0' }, async () => {
    await withFetch(async () => jsonResponse({ choices: [{ message: { content: 'not json' } }] }), async () => {
      const plan = await buildPlaylistPlan(sampleTracks, '', 'Night');
      assert.equal(plan.engine, 'built-in-rules');
      assert.equal(plan.llmFallback, true);
    });
  });
});

test('HTTP suggest and status ignore client provider, model, and key', async () => {
  await withEnv({ AI_PROVIDER: 'xai', XAI_API_KEY: 'sk-owner-http', AI_HTTP_RETRY_MS: '0' }, async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      await withFetch(async () => jsonResponse(providerPayload('responses', samplePlan())), async (calls) => {
        const statusRes = await fetch(`${base}/api/ai/status?provider=openai&model=gpt-6.2-astra&apiKey=sk-query-secret`);
        assert.equal(statusRes.status, 200);
        const status = await statusRes.json();
        assert.equal(status.mode, 'hybrid');
        assert.equal(status.provider, 'Hybrid sorting');
        assert.equal(JSON.stringify(status).includes('sk-query-secret'), false);
        assert.equal(JSON.stringify(status).includes('sk-owner-http'), false);
        assert.equal(JSON.stringify(status).includes('openai'), false);
        assert.equal(JSON.stringify(status).includes('grok'), false);

        const session = await fetch(`${base}/api/status`);
        const cookie = session.headers.get('set-cookie')?.split(';')[0] || '';
        const csv = 'videoId,title,artists\na1,Last Last,Burna Boy\na2,Soundgasm,Rema\n';
        const imported = await fetch(`${base}/api/import/files`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ files: [{ name: 'songs.csv', content: csv }] })
        });
        assert.equal(imported.status, 200);
        const playlist = (await imported.json()).playlists[0];
        const suggest = await fetch(`${base}/api/ai/suggest?provider=deepseek&model=deepseek-flash`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({
            source: 'file',
            playlistId: playlist.id,
            title: playlist.title,
            provider: 'openai',
            model: 'gpt-6.2-astra',
            apiKey: 'sk-body-secret',
            baseUrl: 'https://api.openai.com/v1'
          })
        });
        assert.equal(suggest.status, 200);
        const body = await suggest.json();
        assert.equal(body.engine, 'hybrid-llm+rules');
        assert.equal(body.provider, 'Hybrid sorting');
        assert.equal(body.model, 'guardrails');
        assert.equal(JSON.stringify(body).includes('sk-body-secret'), false);
        assert.equal(JSON.stringify(body).includes('sk-owner-http'), false);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, 'https://api.x.ai/v1/responses');
        assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-owner-http');
        assert.equal(JSON.parse(calls[0].options.body).model, 'grok-4.7');
      }, base);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
});
