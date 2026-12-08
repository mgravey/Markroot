export {};

declare global {
  type ChromeLanguageModelAvailability = 'unavailable' | 'downloadable' | 'downloading' | 'available';

  interface ChromeLanguageModelPromptOptions {
    signal?: AbortSignal;
    responseConstraint?: object;
    omitResponseConstraintInput?: boolean;
  }

  type ChromeLanguageModelExpectedInput =
    { type: 'text'; languages?: readonly string[] } | { type: 'audio'; languages?: readonly string[] };

  type ChromeLanguageModelPromptPart =
    { type: 'text'; value: string } | { type: 'audio'; value: Blob | ArrayBuffer | ArrayBufferView | AudioBuffer };

  interface ChromeLanguageModelPromptMessage {
    role: 'system' | 'user' | 'assistant';
    content: string | readonly ChromeLanguageModelPromptPart[];
  }

  type ChromeLanguageModelPromptInput = string | readonly ChromeLanguageModelPromptMessage[];

  interface ChromeLanguageModelSession {
    readonly contextUsage: number;
    readonly contextWindow: number;
    measureContextUsage(
      input: ChromeLanguageModelPromptInput,
      options?: ChromeLanguageModelPromptOptions,
    ): Promise<number>;
    prompt(input: ChromeLanguageModelPromptInput, options?: ChromeLanguageModelPromptOptions): Promise<string>;
    promptStreaming?(
      input: ChromeLanguageModelPromptInput,
      options?: ChromeLanguageModelPromptOptions,
    ): ReadableStream<string> | AsyncIterable<string>;
    append?(input: ChromeLanguageModelPromptInput, options?: ChromeLanguageModelPromptOptions): Promise<void>;
    clone?(options?: { signal?: AbortSignal }): Promise<ChromeLanguageModelSession>;
    destroy(): void;
  }

  interface ChromeLanguageModelCreateOptions {
    signal?: AbortSignal;
    initialPrompts?: readonly ChromeLanguageModelPromptMessage[];
    expectedInputs?: readonly ChromeLanguageModelExpectedInput[];
    expectedOutputs?: readonly { type: 'text'; languages: readonly string[] }[];
    monitor?: (monitor: EventTarget) => void;
  }

  interface ChromeLanguageModelFactory {
    availability(
      options?: Pick<ChromeLanguageModelCreateOptions, 'expectedInputs' | 'expectedOutputs'>,
    ): Promise<ChromeLanguageModelAvailability>;
    create(options?: ChromeLanguageModelCreateOptions): Promise<ChromeLanguageModelSession>;
  }

  var LanguageModel: ChromeLanguageModelFactory | undefined;
}
