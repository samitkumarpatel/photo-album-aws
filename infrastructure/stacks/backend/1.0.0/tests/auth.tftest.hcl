# Which routes need a token. Run with `terraform init -backend=false && terraform test`; the provider is mocked.
mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
}

variables {
  name = "test"
  lambda = {
    api = {
      http_router  = { "/api" = "/api", "/api/shared" = "/api/shared", "/actuator" = "/actuator" }
      public_paths = ["/api/shared", "/actuator"]
    }
  }
}

run "only_public_paths_skip_the_token" {
  command = plan

  variables {
    api_jwt_authorizer = { issuer = "https://issuer.example", audience = ["client"], scopes = ["openid"] }
  }

  assert {
    condition = module.api_gateway_http.route_authorization == {
      "ANY /api"                 = "JWT"
      "ANY /api/{proxy+}"        = "JWT"
      "ANY /api/shared"          = "NONE"
      "ANY /api/shared/{proxy+}" = "NONE"
      "ANY /actuator"            = "NONE"
      "ANY /actuator/{proxy+}"   = "NONE"
    }
    error_message = "Every route except public_paths must require a JWT."
  }
}

run "without_authorizer_routes_stay_open" {
  command = plan

  assert {
    condition     = alltrue([for type in values(module.api_gateway_http.route_authorization) : type == "NONE"])
    error_message = "No authorizer means no route can require one."
  }
}

run "unknown_public_path_is_rejected" {
  command = plan

  variables {
    lambda = { api = { http_router = { "/api" = "/api" }, public_paths = ["/typo"] } }
  }

  expect_failures = [var.lambda]
}
