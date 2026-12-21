# Build against older glibc than the release runner. Only libc and libcap are needed at runtime.
FROM public.ecr.aws/ubuntu/ubuntu:22.04@sha256:4209ce1ac21c1b5cd9ce7d6e2e575dfc260aa1153edc4bb9bda73f77e3d2ab10 AS builder
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl gcc libc6-dev libcap-dev meson ninja-build pkg-config xz-utils
WORKDIR /build
RUN mkdir /out && curl -fsSL --retry 3 \
    https://github.com/containers/bubblewrap/releases/download/v0.13.1/bubblewrap-0.13.1.tar.xz \
    -o /out/bubblewrap-0.13.1.tar.xz && \
    echo '0e85c8702248b8dd64144f594147553650cdd0e4c951690345faace79c217c4d  /out/bubblewrap-0.13.1.tar.xz' | sha256sum -c - && \
    tar xf /out/bubblewrap-0.13.1.tar.xz --strip-components=1
RUN meson setup build --buildtype=release -Dtests=false -Dselinux=disabled \
    -Dman=disabled -Dbash_completion=disabled -Dzsh_completion=disabled && \
    ninja -C build bwrap && install -s -m 0755 build/bwrap /out/bwrap && \
    cp COPYING /out/ && /out/bwrap --version
FROM scratch
COPY --from=builder /out/ /
