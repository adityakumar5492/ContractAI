function pipelineError(stage, code, message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.name = 'RiskPipelineError';
  error.stage = stage;
  error.code = code;
  error.stagePath = [
    stage,
    ...(Array.isArray(cause?.stagePath) ? cause.stagePath : cause?.stage ? [cause.stage] : []),
  ];
  return error;
}

module.exports = { pipelineError };
