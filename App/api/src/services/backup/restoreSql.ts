import { backupTables, literal, tableName } from './journal.ts';
import { objectReferences } from './references.ts';
import type { SequencePosition } from './verify.ts';

interface RestoreScript {
  confirmation: string;
  checkpoint: string;
  source: { system: string; database: string };
  positions: readonly SequencePosition[];
}

export function beforeRestore({ confirmation, source }: RestoreScript): string {
  return `
    set local action_plan.restore = 'on';
    set local lock_timeout = '15s';
    do $$ begin
      if current_database() <> ${literal(source.database)} or pg_is_in_recovery() or
         (select system_identifier::text from pg_control_system()) <> ${literal(source.system)} or
         not exists(select 1 from plan_backup.restore r join plan_backup.control c using (singleton)
           where r.singleton and c.enabled and c.maintenance and r.applied_at is null and r.confirmation = ${literal(confirmation)}
           for update of r) then
        raise exception 'Restore confirmation or primary identity changed';
      end if;
    end $$;
    insert into plan_backup.return_objects(restore_id, key)
      select ${literal(confirmation)}, key from (${objectReferences}) refs group by key;
    create temporary table restore_bounds on commit drop as select
      (select coalesce(max(epoch), 0) from public.plans) as epoch,
      (select coalesce(max(rev), 0) from public.plans) as rev,
      (select coalesce(max(seq), 0) from public.plans) as seq,
      (select coalesce(max(token_version), 0) from public.users) as token_version,
      (select coalesce(max(version), 0) from public.node_state) as node_version,
      (select coalesce(max(version), 0) from public.line_state) as line_version;
    create temporary table restore_shares on commit drop as select token, revoked_at, expires_at from public.shares;
    create temporary table restore_operations on commit drop as
      select u.uid, o.op_id, o.route, o.request_hash, o.created_at from public.operations o join public.users u on u.id = o.user_id;
    truncate table ${[...backupTables.keys(), 'upload_preview_pages'].map(tableName).join(', ')} restart identity;
  `;
}

export function afterRestore({ confirmation, checkpoint, positions }: RestoreScript): string {
  const setSequences = positions.map(({ sequence, next }) => `alter sequence ${tableName(sequence)} restart with ${BigInt(next)};`).join('\n');
  return `
    ${setSequences}
    update public.plans set
      epoch = greatest((select epoch from pg_temp.restore_bounds), (select max(epoch) from public.plans)) + 1,
      rev = greatest((select rev from pg_temp.restore_bounds), (select max(rev) from public.plans)) + 1,
      seq = greatest((select seq from pg_temp.restore_bounds), (select max(seq) from public.plans)) + 1,
      seq_hash = encode(sha256(convert_to(${literal(confirmation)} || user_id::text, 'UTF8')), 'hex');
    do $$ begin
      if exists (select 1 from public.plans where seq > 9007199254740991 or rev > 9007199254740991) then
        raise exception 'A restored revision exceeds the supported range';
      end if;
    end $$;
    delete from public.changes;
    insert into public.changes(user_id, seq, hash, kind, payload, touched, created_at)
      select user_id, seq, seq_hash, 'plan', json_build_object('kind', 'plan', 'rev', rev, 'ops', null, 'reason', 'restore')::text,
             '[]', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from public.plans;
    update public.users set token_version = greatest((select token_version from pg_temp.restore_bounds),
      (select max(token_version) from public.users)) + 1;
    update public.node_state set version = greatest((select node_version from pg_temp.restore_bounds),
      (select max(version) from public.node_state)) + 1;
    update public.line_state set version = greatest((select line_version from pg_temp.restore_bounds),
      (select max(version) from public.line_state)) + 1;
    update public.api_tokens set revoked_at = coalesce(revoked_at, to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
    update public.password_resets set used_at = coalesce(used_at, to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
    update public.mail_outbox set state = 'uncertain', payload = null where state in ('pending', 'sending');
    update public.app_settings set value = (value::jsonb - 'challenge')::text
      where key = 'smtp_settings_v1' and jsonb_typeof(value::jsonb) = 'object';
    update public.shares s set revoked_at = coalesce(s.revoked_at, o.revoked_at), expires_at = least(s.expires_at, o.expires_at)
      from pg_temp.restore_shares o where o.token = s.token;
    update public.shares s set revoked_at = to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      where revoked_at is null and not exists (select 1 from pg_temp.restore_shares o where o.token = s.token);
    update public.operations set status = 'abandoned', http_status = null, result = null, committed_head = null;
    insert into public.operations(user_id, op_id, route, request_hash, status, created_at, updated_at)
      select u.id, o.op_id, o.route, o.request_hash, 'abandoned', o.created_at, o.created_at
      from pg_temp.restore_operations o join public.users u on u.uid = o.uid on conflict do nothing;
    insert into public.audit_log(at, action, detail)
      values (to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'admin-restore', ${literal(`Backup checkpoint ${checkpoint}`)});
    update plan_backup.control set generation = generation + 1 where singleton;
    update plan_backup.restore set applied_at = clock_timestamp() where singleton and confirmation = ${literal(confirmation)};
  `;
}
