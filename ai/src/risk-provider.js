const { createGroqClient } = require('./rag-generator');

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

function getRiskProvider(env = process.env) {
  const provider = env.AI_RISK_PROVIDER?.trim().toLowerCase() || 'groq';
  if (provider !== 'groq' && provider !== 'gemini') {
    throw new Error('AI_RISK_PROVIDER must be either groq or gemini.');
  }
  return provider;
}

function createGeminiClient(env = process.env) {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY is required for Gemini risk analysis.');
  const { GoogleGenAI } = require('@google/genai');
  return new GoogleGenAI({ apiKey });
}

function getModel(provider, env = process.env, groqModel) {
  if (provider === 'gemini') return env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  return groqModel;
}

async function requestRiskCompletion({
  provider,
  model,
  messages,
  schema,
  maxCompletionTokens,
  env = process.env,
  groqClient,
  geminiClient,
}) {
  if (provider === 'groq') {
    const client = groqClient || createGroqClient(env);
    const completion = await client.chat.completions.create({
      model,
      messages,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'contract_risk_findings', strict: true, schema },
      },
      temperature: 0,
      max_completion_tokens: maxCompletionTokens,
    });
    return completion.choices?.[0]?.message?.content;
  }

  if (provider === 'gemini') {
    const client = geminiClient || createGeminiClient(env);
    const systemInstruction = messages.find((message) => message.role === 'system')?.content;
    const contents = messages.filter((message) => message.role !== 'system').map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: message.content }],
    }));
    const response = await client.models.generateContent({
      model,
      contents,
      config: {
        ...(systemInstruction ? { systemInstruction } : {}),
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
        temperature: 0,
        maxOutputTokens: maxCompletionTokens,
      },
    });
    return response.text;
  }

  throw new Error('Unsupported risk analysis provider.');
}

module.exports = {
  DEFAULT_GEMINI_MODEL,
  getRiskProvider,
  getModel,
  createGeminiClient,
  requestRiskCompletion,
};
