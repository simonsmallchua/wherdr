FROM docker.io/library/debian:stable-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git \
  && rm -rf /var/lib/apt/lists/*
# herdr-core's program only: an image that holds its state gives every container the same machine id.
RUN curl -fsSL https://releases.herdr.dev/core/install.sh | sh \
  && rm -rf /root/.local/state/herdr-core
ENV PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# Add what your project and your agents need here. Never a login or a token.
CMD ["sleep", "infinity"]
