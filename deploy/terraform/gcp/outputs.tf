output "ip" {
  value = google_compute_address.ip.address
}

output "pamon_host" {
  description = "caddy-env PAMON_HOST"
  value       = "${replace(google_compute_address.ip.address, ".", "-")}.sslip.io"
}

output "bucket" {
  value = google_storage_bucket.db.name
}

output "ssh" {
  value = "gcloud compute ssh ${google_compute_instance.host.name} --zone ${var.zone} --project ${var.project} --tunnel-through-iap"
}
