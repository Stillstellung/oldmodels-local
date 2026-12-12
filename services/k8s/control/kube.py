"""Thin adapter over the Kubernetes API, matching the backend's expectations.

Deliberately small: a handful of calls, no watches, no informers, no caching. The
backend's contract is that a read is one non-blocking request and that failures
surface as exceptions so they can be turned into 'unresolved' rather than a
terminal state, so anything cleverer here would work against that.
"""
from __future__ import annotations

from typing import Any


class KubeClient:
    def __init__(self, batch: Any, core: Any) -> None:
        self.batch = batch
        self.core = core

    @classmethod
    def in_cluster(cls) -> "KubeClient":
        from kubernetes import client, config
        config.load_incluster_config()
        return cls(client.BatchV1Api(), client.CoreV1Api())

    @classmethod
    def from_kubeconfig(cls, path: str | None = None) -> "KubeClient":
        from kubernetes import client, config
        config.load_kube_config(config_file=path)
        return cls(client.BatchV1Api(), client.CoreV1Api())

    def create_secret(self, namespace: str, body: dict[str, Any]) -> None:
        self.core.create_namespaced_secret(namespace, body)

    def delete_secret(self, namespace: str, name: str) -> None:
        from kubernetes.client.exceptions import ApiException
        try:
            self.core.delete_namespaced_secret(name, namespace)
        except ApiException as error:
            if error.status != 404:
                raise

    def create_job(self, namespace: str, body: dict[str, Any]) -> str:
        return self.batch.create_namespaced_job(namespace, body).metadata.uid

    def list_jobs(self, namespace: str, label_selector: str) -> list[dict[str, Any]]:
        """Warm Jobs only, in practice: the selector is always a warm one. Errors
        propagate so the backend can call them inconclusive rather than terminal."""
        listing = self.batch.list_namespaced_job(namespace, label_selector=label_selector)
        return [{"name": item.metadata.name, "labels": item.metadata.labels or {},
                 "active": item.status.active or 0,
                 "succeeded": item.status.succeeded or 0,
                 "failed": item.status.failed or 0,
                 # For the restart backoff: a worker that exits on startup must
                 # not be restarted as fast as it fails.
                 "created_at": (item.metadata.creation_timestamp.timestamp()
                                if item.metadata.creation_timestamp else None)}
                for item in listing.items]

    def list_pods(self, namespace: str, label_selector: str) -> list[dict[str, Any]]:
        """Readiness matters as much as the address, because a pod that has not
        finished starting has no IP to offer work to and a terminated one still
        appears in the listing."""
        listing = self.core.list_namespaced_pod(namespace, label_selector=label_selector)
        pods = []
        for item in listing.items:
            conditions = item.status.conditions or []
            pods.append({"name": item.metadata.name, "ip": item.status.pod_ip,
                         "phase": item.status.phase,
                         "ready": any(condition.type == "Ready" and condition.status == "True"
                                      for condition in conditions),
                         "labels": item.metadata.labels or {}})
        return pods

    def read_job(self, namespace: str, name: str) -> dict[str, Any] | None:
        """None means 'no such Job', which the backend treats as inconclusive
        rather than as a failure. Any other error propagates."""
        from kubernetes.client.exceptions import ApiException
        try:
            job = self.batch.read_namespaced_job_status(name, namespace)
        except ApiException as error:
            if error.status == 404:
                return None
            raise
        status = job.status
        return {
            "metadata": {"annotations": job.metadata.annotations or {}},
            "status": {"succeeded": status.succeeded or 0, "failed": status.failed or 0},
        }

    def delete_job(self, namespace: str, name: str) -> None:
        from kubernetes.client.exceptions import ApiException
        from kubernetes.client import V1DeleteOptions
        try:
            # Background propagation so the pod goes with the Job. An
            # acknowledgement is not proof that compute stopped; the dispatcher
            # already assumes that and holds the reservation to the deadline.
            self.batch.delete_namespaced_job(
                name, namespace, body=V1DeleteOptions(propagation_policy="Background"))
        except ApiException as error:
            if error.status != 404:
                raise
