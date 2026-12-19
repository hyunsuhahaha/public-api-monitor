variable "project" {
  description = "GCP project ID"
  type        = string
}

# e2-micro is in the free tier only in us-west1, us-central1 and us-east1.
variable "region" {
  type    = string
  default = "us-west1"
}

variable "zone" {
  type    = string
  default = "us-west1-b"
}

variable "name" {
  description = "VM, service account and static IP name"
  type        = string
  default     = "pamon-host"
}

variable "disk_gb" {
  description = "Standard persistent disk; 30 GB is the free-tier limit"
  type        = number
  default     = 30
}
