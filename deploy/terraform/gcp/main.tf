# The production host: one free-tier e2-micro that runs pamon every 5 minutes (deploy/gcp/host),
# its SQLite database replicated by Litestream to a private bucket, and its settings in
# Secret Manager. Only the Cloudflare Worker (deploy/access) is meant to reach it.

locals {
  sa_member = "serviceAccount:${google_service_account.host.email}"
  # Secrets the VM reads at setup (setup.sh). pamon-seed-key is the old backup passphrase:
  # kept here, never read by the server.
  secrets_read_by_host = ["pamon-env", "caddy-env"]
  secrets              = concat(local.secrets_read_by_host, ["pamon-seed-key"])
}

resource "google_project_service" "apis" {
  for_each           = toset(["compute.googleapis.com", "storage.googleapis.com", "secretmanager.googleapis.com", "iap.googleapis.com"])
  service            = each.key
  disable_on_destroy = false
}

# The VM's identity: write its own bucket, read two secrets, nothing else. No key file.
resource "google_service_account" "host" {
  account_id   = var.name
  display_name = var.name
}

resource "google_storage_bucket" "db" {
  name                        = "${var.project}-db"
  location                    = upper(var.region)
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  soft_delete_policy {
    retention_duration_seconds = 604800
  }
  depends_on = [google_project_service.apis]
}

resource "google_storage_bucket_iam_member" "host_db" {
  bucket = google_storage_bucket.db.name
  role   = "roles/storage.objectAdmin"
  member = local.sa_member
}

# Only the containers: the values are added with
#   gcloud secrets versions add <name> --data-file=-
resource "google_secret_manager_secret" "s" {
  for_each  = toset(local.secrets)
  secret_id = each.key
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_iam_member" "host" {
  for_each  = toset(local.secrets_read_by_host)
  secret_id = google_secret_manager_secret.s[each.key].id
  role      = "roles/secretmanager.secretAccessor"
  member    = local.sa_member
}

resource "google_compute_firewall" "web" {
  name          = "allow-web"
  network       = "default"
  source_ranges = ["0.0.0.0/0"]
  target_tags   = ["web"]
  # one rule per port, as gcloud --allow=tcp:80,tcp:443 created it
  dynamic "allow" {
    for_each = ["443", "80"]
    content {
      protocol = "tcp"
      ports    = [allow.value]
    }
  }
  depends_on = [google_project_service.apis]
}

# SSH only through Google's IAP tunnel (gcloud compute ssh --tunnel-through-iap): port 22
# is closed to the internet, and a session needs both OS Login and IAP permission. The
# network's default-allow-ssh and default-allow-rdp (0.0.0.0/0) were deleted.
resource "google_compute_firewall" "iap_ssh" {
  name          = "allow-iap-ssh"
  network       = "default"
  source_ranges = ["35.235.240.0/20"]
  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
  depends_on = [google_project_service.apis]
}

# The Worker's ORIGIN_URL and caddy-env's PAMON_HOST (<ip with dashes>.sslip.io) depend on it.
resource "google_compute_address" "ip" {
  name       = "pamon-ip"
  depends_on = [google_project_service.apis]
}

resource "google_compute_instance" "host" {
  name                      = var.name
  machine_type              = "e2-micro"
  tags                      = ["web"]
  deletion_protection       = true
  allow_stopping_for_update = true

  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = var.disk_gb
      type  = "pd-standard"
    }
  }

  network_interface {
    network = "default"
    access_config {
      nat_ip       = google_compute_address.ip.address
      network_tier = "PREMIUM"
    }
  }

  service_account {
    email  = google_service_account.host.email
    scopes = ["cloud-platform"]
  }

  metadata = {
    enable-oslogin = "TRUE"
  }

  shielded_instance_config {
    enable_secure_boot          = false
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  lifecycle {
    # A newer debian-12 image must not replace the running VM (and its database).
    ignore_changes = [boot_disk[0].initialize_params[0].image]
  }
}
