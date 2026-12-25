const { RISK_CATEGORIES, RISK_SEVERITIES } = require('./risk.config');
const { CLAUSE_TYPES } = require('./clause.config');

const sourceChunksSchema = {
  type: 'array',
  items: { type: 'integer' },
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
          text: { type: 'string' },
          sourceChunks: sourceChunksSchema,
        },
        required: ['type', 'title', 'summary', 'text', 'sourceChunks'],
      },
    },
  },
  required: ['clauses'],
});

const strictJsonResponseFormat = (name, schema) => ({
  type: 'json_schema',
  json_schema: { name, strict: true, schema },
});

module.exports = {
  RISK_RESPONSE_SCHEMA,
  CLAUSE_RESPONSE_SCHEMA,
  strictJsonResponseFormat,
};
