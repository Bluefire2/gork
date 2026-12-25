import { CallableTool, Content, FunctionCallingConfigMode, GoogleGenAI, Part } from '@google/genai';
import { addTokens, Trace } from './trace';

// Upper bound on rounds of tool calls per reply. Wiki pages are read a section at a time, so
// research questions take several. Past this, Gemini answers with what it has.
const MAX_TOOL_CALLS = 10;
// Sent after the last round's results. Turning function calling off alone isn't enough: the
// model still asks for another tool, with no text.
const OUT_OF_TOOL_CALLS = 'You have no tool calls left. Answer now with what you have found, and say what you could not look up.';

export interface Answer {
  text?: string;
  // The whole exchange, with every tool call and result
  history: Content[];
}

/**
 * Asks Gemini for an answer, running the tools it calls until it gives one. This is the SDK's
 * automatic function calling done by hand, for two things the SDK can't do: stop after a tool
 * call that ends the reply, instead of paying to resend everything (images included) for an
 * answer nobody sees; and count the tokens of every request, not only the last.
 * @param done - Checked after each round of tool calls: true ends the exchange, without text
 */
export async function generateAnswer(
  genAI: GoogleGenAI,
  model: string,
  parts: Part[],
  callableTools: CallableTool[],
  trace: Trace,
  done: () => boolean
): Promise<Answer> {
  const history: Content[] = [{ role: 'user', parts }];
  const tools = await Promise.all(callableTools.map((tool) => tool.tool()));

  for (let round = 0; round < MAX_TOOL_CALLS; round++) {
    const response = await genAI.models.generateContent({
      model,
      contents: history,
      config: tools.length > 0 ? { tools } : undefined,
    });
    addTokens(trace, response);
    const calls = response.functionCalls;
    const content = response.candidates?.[0]?.content;
    if (tools.length === 0 || !calls?.length || !content) return { text: response.text, history };

    // Every tool gets all of the calls, and answers its own
    const results: Part[] = [];
    for (const tool of callableTools) results.push(...await tool.callTool(calls));
    // The model's turn goes back as it came: it can hold thought signatures Gemini needs
    history.push(content, { role: 'user', parts: results });
    if (done()) return { history };
  }

  console.log(`Tool call limit (${MAX_TOOL_CALLS}) reached; asking for an answer without tools`);
  trace.toolLimitReached = true;
  const final = await genAI.models.generateContent({
    model,
    contents: [...history, { role: 'user', parts: [{ text: OUT_OF_TOOL_CALLS }] }],
    config: { tools, toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.NONE } } },
  });
  addTokens(trace, final);
  return { text: final.text, history };
}
