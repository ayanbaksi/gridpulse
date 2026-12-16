// OpenAPI 3.1 description of the public developer API, served at /api/v1/openapi.json and
// rendered by the Developers page.
import { REGIONS } from '../../shared/regions.js';
import { INDEXES } from '../../shared/intensity.js';

const regionParam = {
  name: 'region',
  in: 'query',
  required: false,
  description: 'Region id (0-14) or slug. Defaults to `gb`, the whole of Great Britain.',
  schema: { type: 'string', default: 'gb', examples: ['gb', 'london', '13'] },
};

export function buildOpenApi({ serverUrl = '/', rateLimit }) {
  const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
  const ok = (schema, description) => ({ description, content: { 'application/json': { schema } } });
  const errors = {
    400: { description: 'Invalid parameters', content: { 'application/json': { schema: ref('Error') } } },
    401: { description: 'Missing or unknown API key', content: { 'application/json': { schema: ref('Error') } } },
    429: { description: `Rate limit exceeded (${rateLimit.max} requests per ${rateLimit.windowMs / 1000} s per key). See \`Retry-After\`.`, content: { 'application/json': { schema: ref('Error') } } },
    503: { description: 'No data yet (the server is still warming up)', content: { 'application/json': { schema: ref('Error') } } },
  };
  const envelope = (data) => ({ type: 'object', required: ['data', 'meta'], properties: { data, meta: ref('Meta') } });

  return {
    openapi: '3.1.0',
    info: {
      title: 'GridPulse API',
      version: '1.0.0',
      summary: 'Carbon intensity now, a 48-hour forecast and the best time to run a flexible job, for Great Britain.',
      description:
        'Read-only endpoints over GridPulse\'s cached copy of the grid data, so they are fast and never hit the upstream source. ' +
        'Data comes from the National Grid ESO Carbon Intensity API (Great Britain). When `meta.simulated` is true the numbers are simulated, not real. ' +
        'Create a key on the Developers page and send it as `Authorization: Bearer <key>`.',
      license: { name: 'MIT', identifier: 'MIT' },
    },
    servers: [{ url: serverUrl }],
    'x-rate-limit': { max: rateLimit.max, windowMs: rateLimit.windowMs },
    security: [{ bearer: [] }],
    tags: [{ name: 'Intensity' }, { name: 'Scheduling' }],
    paths: {
      '/api/v1/regions': {
        get: { tags: ['Intensity'], operationId: 'listRegions', summary: 'Every region with its current intensity', responses: { 200: ok(envelope({ type: 'array', items: ref('RegionNow') }), 'Regions, lowest intensity first'), 401: errors[401], 429: errors[429], 503: errors[503] } },
      },
      '/api/v1/now': {
        get: {
          tags: ['Intensity'],
          operationId: 'getNow',
          summary: 'Current carbon intensity and generation mix',
          parameters: [regionParam],
          responses: { 200: ok(envelope(ref('Now')), 'The current 30-minute period'), 400: errors[400], 401: errors[401], 429: errors[429], 503: errors[503] },
        },
      },
      '/api/v1/forecast': {
        get: {
          tags: ['Intensity'],
          operationId: 'getForecast',
          summary: '48-hour forecast in 30-minute periods, with the greenest windows',
          parameters: [regionParam],
          responses: { 200: ok(envelope(ref('Forecast')), 'Forecast from the current period'), 400: errors[400], 401: errors[401], 429: errors[429], 503: errors[503] },
        },
      },
      '/api/v1/best-window': {
        get: {
          tags: ['Scheduling'],
          operationId: 'getBestWindow',
          summary: 'The greenest contiguous window for a job before a deadline',
          description: 'Give `hours` and either `before` (a time) or `within` (hours from now). Windows follow the grid\'s 30-minute periods; durations round up to the next half hour. Ties go to the earliest window.',
          parameters: [
            { name: 'hours', in: 'query', required: true, description: 'How long the job runs, 0.5 to 24 hours', schema: { type: 'number', minimum: 0.5, maximum: 24, examples: [2] } },
            { name: 'before', in: 'query', required: false, description: 'Deadline: ISO 8601 time or Unix milliseconds', schema: { type: 'string', examples: ['2026-12-17T07:00:00Z'] } },
            { name: 'within', in: 'query', required: false, description: 'Deadline as hours from now (used when `before` is absent). Defaults to 24.', schema: { type: 'number', examples: [12] } },
            { name: 'kwh', in: 'query', required: false, description: 'Energy the job uses, to estimate grams of CO2 saved', schema: { type: 'number', minimum: 0, examples: [1.2] } },
            regionParam,
          ],
          responses: {
            200: ok(envelope(ref('BestWindow')), 'The best window and how it compares with starting now'),
            400: errors[400],
            401: errors[401],
            422: { description: 'The job cannot fit before the deadline (`deadline_too_soon`)', content: { 'application/json': { schema: ref('Error') } } },
            429: errors[429],
            503: errors[503],
          },
        },
      },
    },
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'An API key from the Developers page. `X-API-Key: <key>` also works.' } },
      schemas: {
        Error: { type: 'object', required: ['error', 'message'], properties: { error: { type: 'string', examples: ['invalid_hours'] }, message: { type: 'string' } } },
        Meta: {
          type: 'object',
          properties: {
            source: { type: 'string', examples: ['uk', 'simulated'] },
            simulated: { type: 'boolean', description: 'True when the numbers are simulated rather than from the grid operator' },
            updatedAt: { type: 'string', format: 'date-time' },
            attribution: { type: 'string' },
          },
        },
        Region: { type: 'object', properties: { id: { type: 'integer', enum: REGIONS.map((r) => r.id) }, slug: { type: 'string', enum: REGIONS.map((r) => r.slug) }, name: { type: 'string' } } },
        Index: { type: 'string', enum: INDEXES },
        Period: {
          type: 'object',
          properties: {
            from: { type: 'string', format: 'date-time' },
            to: { type: 'string', format: 'date-time' },
            intensity: { type: 'number', description: 'gCO2/kWh: the actual value when measured, else the forecast' },
            forecast: { type: ['number', 'null'] },
            actual: { type: ['number', 'null'] },
            index: ref('Index'),
          },
        },
        RegionNow: { allOf: [ref('Region'), { type: 'object', properties: { intensity: { type: 'number' }, index: ref('Index'), lowCarbonPercent: { type: 'number' } } }] },
        Now: {
          type: 'object',
          properties: {
            region: ref('Region'),
            period: ref('Period'),
            mix: { type: 'array', items: { type: 'object', properties: { fuel: { type: 'string' }, percent: { type: 'number' } } } },
            lowCarbonPercent: { type: 'number' },
          },
        },
        Window: { type: 'object', properties: { from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' }, average: { type: 'number' }, index: ref('Index') } },
        Forecast: { type: 'object', properties: { region: ref('Region'), periods: { type: 'array', items: ref('Period') }, greenestWindows: { type: 'array', items: ref('Window') } } },
        BestWindow: {
          type: 'object',
          properties: {
            region: ref('Region'),
            window: ref('Window'),
            startNow: ref('Window'),
            waitMinutes: { type: 'integer' },
            savingPerKwh: { type: 'number', description: 'gCO2 saved per kWh versus starting now' },
            savingPercent: { type: 'number' },
            kwh: { type: 'number' },
            savedGrams: { type: 'integer' },
            horizonLimited: { type: 'boolean', description: 'True when the deadline is beyond the forecast and only the forecast was searched' },
          },
        },
      },
    },
  };
}
