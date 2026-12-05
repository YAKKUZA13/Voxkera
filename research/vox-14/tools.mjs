const parameter = (name, values) => ({
  type: 'object', properties: { [name]: { type: 'string', enum: values } },
  required: [name], additionalProperties: false,
});

export const runTool = {
  name: 'run_case', description: 'Generate 16 models in the selected mode and send the camera input during the run.',
  inputSchema: parameter('mode', ['unique', 'shared']),
};

export const readTool = {
  name: 'read_case', description: 'Read the latest case summary, stage timings or captured CPU sample attribution.',
  inputSchema: parameter('section', ['summary', 'stages', 'cpu']), annotations: { readOnlyHint: true },
};

export const profileTool = {
  name: 'profile_case', description: 'Repeat the selected case under the browser CPU sampler and return attributed samples.',
  inputSchema: parameter('mode', ['unique', 'shared']),
};

export const inspectTool = {
  name: 'inspect_page', description: 'Read the visible accessible DOM and screenshot of the benchmark.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

export const diagnostics = [runTool, readTool];
