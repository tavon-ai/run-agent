const piTools = {
  read: "read", search: ["grep", "find"], bash: "bash", write: "write",
  readArgs: path => ({ path }), writeArgs: (path, content) => ({ path, content }),
};

export const runtimeTools = {
  copilot: {
    read: "view", search: ["grep", "glob"], bash: "bash", write: "create",
    readArgs: path => ({ path }), writeArgs: (path, file_text) => ({ path, file_text }),
  },
  claude: {
    read: "Read", search: ["Grep", "Glob"], bash: "Bash", write: "Write",
    readArgs: file_path => ({ file_path }), writeArgs: (file_path, content) => ({ file_path, content }),
  },
  pi: piTools,
  "pi-durable": piTools,
};
