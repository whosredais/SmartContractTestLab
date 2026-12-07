# Network needed only to build this image. Run tests with --network none.
FROM ghcr.io/foundry-rs/foundry:stable@sha256:043752653d5be351c71709091b3db97c4421c907eb40ea294195e7f532aadf46
USER root
ADD --checksum=sha256:fb03a29a517452b9f12bcf459ef37d0a543765bb3bbc911e70a87d6a37c30d5f https://github.com/ethereum/solidity/releases/download/v0.8.24/solc-static-linux /usr/local/bin/solc
RUN chmod 755 /usr/local/bin/solc && /usr/local/bin/solc --version && forge --version
WORKDIR /workspace
