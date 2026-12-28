variable "admin_email" {
  description = "First admin's email. Keep it out of git: set it in admin.auto.tfvars (ignored) or TF_VAR_admin_email."
  type        = string
}

variable "require_sign_in" {
  description = "Reject API requests without a valid token. Set false only for the first rollout step, before the frontend sends tokens."
  type        = bool
  default     = true
}
