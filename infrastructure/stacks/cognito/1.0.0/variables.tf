variable "name" {
  description = "User pool name and prefix for related resources, for example \"photo-album-dev\"."
  type        = string
}

variable "login_domain_prefix" {
  description = "Cognito login domain prefix, unique in the Region: https://<prefix>.auth.<region>.amazoncognito.com."
  type        = string
}

variable "login_domain" {
  description = "Hostname for the sign-in pages, for example \"auth.example.com\", in the zone route53_zone_id. Also turns on passkeys, which stop working if this changes. Null keeps only the prefix domain."
  type        = string
  default     = null
}

variable "email_domain" {
  description = "Domain that sends sign-in codes through Amazon SES."
  type        = string
}

variable "route53_zone_id" {
  description = "Public hosted zone of email_domain, for the SES verification and DKIM records and the login_domain certificate."
  type        = string
}

variable "sender_name" {
  description = "Display name on sign-in emails."
  type        = string
}

variable "admin_email" {
  description = "First admin. Becomes a user in the admin group and is registered with SES, which emails a confirmation link."
  type        = string

  validation {
    condition     = can(regex("^[^@\\sA-Z]+@[^@\\sA-Z]+\\.[^@\\sA-Z]+$", var.admin_email))
    error_message = "admin_email must be a lowercase email address."
  }
}

variable "site_urls" {
  description = "Site origins without a trailing slash that may start sign-in, for example \"https://example.com\"."
  type        = list(string)

  validation {
    condition     = alltrue([for url in var.site_urls : can(regex("^(https://|http://localhost)[^/]*$", url))])
    error_message = "site_urls must be https origins (or http://localhost) without a path or trailing slash."
  }
}

variable "session_days" {
  description = "Days until a signed-in user needs a new emailed code."
  type        = number
  default     = 7
}
