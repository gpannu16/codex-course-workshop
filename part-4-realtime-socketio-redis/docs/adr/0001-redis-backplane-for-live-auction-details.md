# Use Redis for cross-instance live auction fanout

Auction detail updates use Socket.IO rooms, with Redis Pub/Sub carrying broadcasts between API instances. PostgreSQL remains the source of truth and the API emits only after a bid commits; socket delivery is best effort, and reconnecting clients reload the current detail instead of replaying a durable event log. This keeps the read path current while avoiding a second persistence mechanism for bid state.
