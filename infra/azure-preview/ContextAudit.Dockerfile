# CI only. Export this COPY from a stopped container to inspect the actual context.
FROM scratch
COPY . /context/
CMD ["/never-run"]
