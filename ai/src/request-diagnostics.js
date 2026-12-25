function getCompletionRequestDiagnostics({ messages, chunks, model, maxCompletionTokens, temperature, reasoningEffort }) {
  const systemMessageCharacters = messages
    .filter((message) => message.role === 'system')
    .reduce((total, message) => total + message.content.length, 0);
  const userMessageCharacters = messages
    .filter((message) => message.role === 'user')
    .reduce((total, message) => total + message.content.length, 0);
  const inputCharacters = messages.reduce((total, message) => total + message.content.length, 0);
  const sourceTextCharacters = chunks.reduce((total, chunk) => total + chunk.text.length, 0);

  return {
    model,
    settings: {
      maxCompletionTokens,
      maxTokensSent: false,
      temperature,
      reasoningEffort: reasoningEffort ?? null,
      reasoningEffortSent: reasoningEffort !== undefined,
      includeReasoningSent: false,
      topPSent: false,
      streamSent: false,
    },
    input: {
      messageCount: messages.length,
      systemMessageCharacters,
      userMessageCharacters,
      inputCharacters,
      estimatedInputTokens: Math.ceil(inputCharacters / 4),
      tokenEstimate: 'ceil(input characters / 4); approximate, not model-tokenizer output',
      retrievedChunkCount: chunks.length,
      retrievedChunkTextCharacters: sourceTextCharacters,
    },
  };
}

module.exports = { getCompletionRequestDiagnostics };
