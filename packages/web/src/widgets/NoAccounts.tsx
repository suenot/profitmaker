import { Wallet } from 'lucide';
import type { IconNode } from 'lucide';
import { EmptyState } from '../ui/EmptyState';
import type { SystemEnv } from './env';

/** What an account widget shows before the user has an exchange account, with the way to add one. */
export function NoAccounts(props: { system: SystemEnv; text: string; icon?: IconNode }) {
  return (
    <EmptyState
      icon={props.icon ?? Wallet}
      title="No exchange accounts"
      text={props.text}
      action={props.system.accounts.manageable() ? { label: 'Add an account', onClick: () => props.system.accounts.open() } : undefined}
    />
  );
}
