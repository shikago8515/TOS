# TOS Deploy Notes

## Queue services

Start Redis and RabbitMQ for the shared TOS task queue:

```bash
cd TOS/deploy
docker compose -f docker-compose.queue.yml up -d
```

Default local development keeps `queue.mode: memory`, so the backend runs without
Docker. On the server, switch the backend to RabbitMQ after the services are up:

```bash
TOS_QUEUE_MODE=rabbitmq
TOS_RABBITMQ_URL=amqp://tos_app:<password>@172.16.48.208:5672/
TOS_QUEUE_NAME=tos.tasks.default
```

Use Redis for lightweight state, locks, progress, and worker heartbeats:

```bash
TOS_REDIS_HOST=172.16.48.208
TOS_REDIS_PORT=6379
TOS_REDIS_DB=0
```

RabbitMQ management UI is available on port `15672` when the compose file is
running. Change the default password before any production-style deployment.
