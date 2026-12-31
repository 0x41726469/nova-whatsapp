module.exports = {
  apps: [
    {
      name: 'nova-whatsapp',
      script: './dist/index.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      exp_backoff_restart_delay: 2000,
      max_restarts: 15,
      min_uptime: '15s',
      kill_timeout: 8000,
      node_args: '--max-old-space-size=384',
      max_memory_restart: '480M',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      out_file: './logs/pm2-out.log',
      error_file: './logs/pm2-err.log',
      merge_logs: true,
      env: {
        NODE_ENV: 'production',
        TZ: 'Asia/Jakarta',
      },
    },
  ],
};
