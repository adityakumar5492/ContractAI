const { RISK_CATEGORIES, RISK_SEVERITIES } = require('./risk.config');
const { CLAUSE_TYPES } = require('./clause.config');

const sourceChunksSchema = {
  type: 'array',
  items: { type: 'integer' },
};

const clauseSourceReferencesSchema = {
  type: 'array',
  items: { type: 'string' },
};

const RISK_RESPONSE_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          category: { type: 'string', enum: [...RISK_CATEGORIES] },
          severity: { type: 'string', enum: [...RISK_SEVERITIES] },
          title: { type: 'string' },
          description: { type: 'string' },
          evidence: { type: 'string' },
          sourceChunks: sourceChunksSchema,
          relatedPolicyId: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        },
        required: ['category', 'severity', 'title', 'description', 'evidence', 'sourceChunks', 'relatedPolicyId'],
      },
    },
  },
  required: ['findings'],
});

const CLAUSE_RESPONSE_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    clauses: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          type: { type: 'string', enum: [...CLAUSE_TYPES] },
          title: { type: 'string' },
          summary: { type: 'string' },
          quotedText: { type: 'string' },
          sourceChunks: clauseSourceReferencesSchema,
        },
        required: ['type', 'title', 'summary', 'quotedText', 'sourceChunks'],
      },
    },
  },
  required: ['clauses'],
});

const strictJsonResponseFormat = (name, schema) => ({
  type: 'json_schema',
  json_schema: { name, strict: true, schema },
});

function createClauseResponseSchema(referenceIds) {
  if (!Array.isArray(referenceIds) || referenceIds.length === 0 ||
      referenceIds.some((id) => typeof id !== 'string' || !/^CHUNK_[A-Z]+\d+$/.test(id)) ||
      new Set(referenceIds).size !== referenceIds.length) {
    throw new Error('Clause schema requires unique valid source reference IDs.');
  }
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      clauses: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: [...CLAUSE_RESPONSE_SCHEMA.properties.clauses.items.properties.type.enum] },
            title: { type: 'string' },
            summary: { type: 'string' },
            quotedText: { type: 'string' },
            sourceChunks: { type: 'array', items: { type: 'string', enum: [...referenceIds] } },
          },
          required: ['type', 'title', 'summary', 'quotedText', 'sourceChunks'],
        },
      },
    },
    required: ['clauses'],
  };
}

function getSchemaRequestDiagnostics(model, responseFormat) {
  const schema = responseFormat?.json_schema?.schema;
  const shapes = [];
  const visit = (node, path) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'object' && node.properties && typeof node.properties === 'object') {
      shapes.push({
        path,
        properties: Object.keys(node.properties),
        required: Array.isArray(node.required) ? [...node.required] : [],
        additionalProperties: node.additionalProperties,
      });
      for (const [key, value] of Object.entries(node.properties)) visit(value, `${path}.${key}`);
    }
    if (node.type === 'array' && node.items) visit(node.items, `${path}[]`);
    if (Array.isArray(node.anyOf)) node.anyOf.forEach((item, index) => visit(item, `${path}.anyOf[${index}]`));
  };
  visit(schema, '$');
  return {
    model,
    responseFormatType: responseFormat?.type ?? null,
    schemaName: responseFormat?.json_schema?.name ?? null,
    strict: responseFormat?.json_schema?.strict ?? null,
    objectShapes: shapes,
  };
}

module.exports = {
  RISK_RESPONSE_SCHEMA,
  CLAUSE_RESPONSE_SCHEMA,
  createClauseResponseSchema,
  strictJsonResponseFormat,
  getSchemaRequestDiagnostics,
};
