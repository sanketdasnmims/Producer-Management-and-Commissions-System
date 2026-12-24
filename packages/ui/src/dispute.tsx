import type { Dispute } from './types.js';
import { Tag, Trace } from './ui.js';

export const DisputeStatus = ({ dispute }: { readonly dispute: Dispute }) =>
  dispute.status === 'WITH_PERSON' ? (
    <Tag tone="wait">With a person</Tag>
  ) : (
    <Tag tone="good">{dispute.status === 'CLOSED' ? 'Closed' : 'Answered'}</Tag>
  );

export const Conversation = ({ dispute }: { readonly dispute: Dispute }) => (
  <ol className="stack narrow">
    {dispute.messages.map((message, index) => (
      <li key={index} className={`note stack tight ${message.author === 'AI' ? 'accent' : ''}`}>
        <h3>{message.author === 'AI' ? 'Assistant (AI)' : message.authorName}</h3>
        <p>{message.body}</p>
        {message.steps.length > 0 ? <Trace steps={message.steps} /> : null}
      </li>
    ))}
  </ol>
);
