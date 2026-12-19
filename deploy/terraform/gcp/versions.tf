terraform {
  required_version = ">= 1.6"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 6.0, < 8.0"
    }
  }
  # State stays on the admin's machine (gitignored). It holds no secret values: the
  # secrets' contents are written with gcloud, never through Terraform.
}

provider "google" {
  project = var.project
  region  = var.region
  zone    = var.zone
}
