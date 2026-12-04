// Speaking the answer to a spoken request (spec 7.11, from DI-Next's speech tap): text and notice
// blocks are read as they appear, data answers say they come from the snapshot, and a slow run gets a
// short acknowledgement after 3 seconds. Tables and charts are not read aloud.
import type { RunSink } from '@rdi/agents';
import { DATA_DATE, PHRASES, speakable, type VoiceGateway } from '@rdi/voice';

/** Agents whose answers are about the school's data. */
const DATA_AGENTS = /Analytics|Attendance|Behavior|Enrollment|Student/;

export function spoken(sink: RunSink, voice: VoiceGateway, threadId: string, owner: string): { sink: RunSink; done: () => void } {
  let dataAgent = false;
  let saidDate = false;
  let spoke = false;
  const say = (text: string) => {
    if (!text.trim() || sink.signal.aborted) return;
    clearTimeout(ack);
    spoke = true;
    voice.speak(threadId, text, owner);
  };
  const ack = setTimeout(() => !spoke && say(PHRASES.working), 3000);
  return {
    done: () => clearTimeout(ack),
    sink: {
      ...sink,
      routing: (agent, reason) => {
        if (DATA_AGENTS.test(agent)) dataAgent = true;
        sink.routing(agent, reason);
      },
      text: async (markdown, agent, sources) => {
        const date = dataAgent && !saidDate ? ` ${DATA_DATE}` : '';
        saidDate ||= Boolean(date);
        say(`${speakable(markdown)}${date}`);
        await sink.text(markdown, agent, sources);
      },
      block: async (block) => {
        if (block.type === 'notice') say(speakable(String((block.data as { message?: string }).message ?? '')));
        await sink.block(block);
      },
    },
  };
}
