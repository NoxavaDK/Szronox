-- PLAN-KEY-01: a third access-key scope, `plan`, for Kuba's assistant (Varian) to read and edit
-- the publication plan. No table changes: the plan stays on app.reels (0011/0012) and grants on
-- app.access_keys are unchanged. Additive; the previous release never reads the new value.
alter table app.access_keys drop constraint if exists access_keys_scope_check;
alter table app.access_keys
  add constraint access_keys_scope_check check (scope in ('live_feed', 'monitor_collect', 'plan'));
