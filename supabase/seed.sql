-- Optional minimal default configuration for NOVA WhatsApp Bot.
-- Contains no secrets or personal data.

INSERT INTO public.bot_config (key, value, description)
VALUES
  ('app.name', '"NOVA"'::jsonb, 'Display name of the WhatsApp bot'),
  ('rate_limit.default_cooldown_ms', '1500'::jsonb, 'Default per-user command cooldown in milliseconds')
ON CONFLICT (key) DO NOTHING;
