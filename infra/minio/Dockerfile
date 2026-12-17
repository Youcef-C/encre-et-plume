# Local and CI object storage (F-10). MinIO no longer publishes images or binaries (the minio/minio and minio/mc
# Docker Hub repositories are gone, quay.io asks for a login, dl.min.io answers 410), so the server and the `mc`
# client are built from source, pinned to a commit so every machine gets the same build.
# ponytail: one image holds both binaries; the bucket init job reuses it. Bump the refs to update MinIO.
FROM golang:1.24-alpine AS build
ARG MINIO_REF=7aac2a2c5b7c882e68c1ce017d8256be2feea27f
ARG MC_REF=77f82e18b5401a65958f1619df6ebb994634bd88
ENV CGO_ENABLED=0 GOFLAGS=-trimpath
RUN go install -ldflags "-s -w" github.com/minio/minio@${MINIO_REF} \
 && go install -ldflags "-s -w" github.com/minio/mc@${MC_REF}

FROM alpine:3.21
COPY --from=build /go/bin/minio /go/bin/mc /usr/bin/
ENTRYPOINT ["minio"]
