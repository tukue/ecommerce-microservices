package com.grocery.microservices.order.service;

import com.grocery.microservices.order.client.*;
import com.grocery.microservices.order.config.AuthenticatedCustomer;
import com.grocery.microservices.order.eventstore.OrderEventStore;
import com.grocery.microservices.order.model.Order;
import com.grocery.microservices.order.repository.OrderRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.junit.jupiter.SpringJUnitConfig;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Exercises real Spring transaction advice, including failures after the target returns. */
@SpringJUnitConfig(CheckoutTransactionTest.Config.class)
class CheckoutTransactionTest {
    @Autowired OrderService orders;
    @Autowired OrderRepository repository;
    @Autowired CartClient carts;
    @Autowired ProductClient products;
    @Autowired CommitFailingTransactionManager transactions;

    @BeforeEach
    void setUp() {
        reset(repository, carts, products);
        transactions.failure = null;
        transactions.commits = 0;
        when(repository.findFirstByUserIdAndIdempotencyKey("customer", "key"))
                .thenAnswer(invocation -> {
                    assertTrue(TransactionSynchronizationManager.isActualTransactionActive());
                    return Optional.empty();
                });
        when(carts.getCart(1L, "Bearer token")).thenAnswer(invocation -> {
            assertFalse(TransactionSynchronizationManager.isActualTransactionActive());
            return new CartSnapshot(1L, List.of(new CartItemSnapshot(10L, 101L, "Apple", 2.5, 1)));
        });
        doAnswer(invocation -> {
            assertFalse(TransactionSynchronizationManager.isActualTransactionActive());
            return null;
        }).when(carts).markCheckedOut(1L, "Bearer token");
        when(repository.save(any(Order.class))).thenAnswer(invocation -> {
            assertTrue(TransactionSynchronizationManager.isActualTransactionActive());
            return invocation.getArgument(0);
        });
    }

    @Test
    void returnsOrderOnlyAfterPersistenceCommits() {
        Order saved = checkout();
        assertEquals("key", saved.getIdempotencyKey());
        assertEquals(2, transactions.commits);
        assertFalse(TransactionSynchronizationManager.isActualTransactionActive());
        verify(carts, never()).markOpen(anyLong(), any());
        verify(products, never()).release(anyString(), any());
    }

    @Test
    void suspendsCallingTransactionDuringCheckout() {
        new TransactionTemplate(transactions).executeWithoutResult(status -> {
            assertTrue(TransactionSynchronizationManager.isActualTransactionActive());
            checkout();
            assertTrue(TransactionSynchronizationManager.isActualTransactionActive());
        });
    }

    @Test
    void compensatesWhenCommitFailsAfterSaveReturns() {
        RuntimeException failure = new IllegalStateException("commit failed");
        doAnswer(invocation -> {
            assertTrue(TransactionSynchronizationManager.isActualTransactionActive());
            transactions.failure = failure;
            return invocation.getArgument(0);
        }).when(repository).save(any(Order.class));
        assertSame(failure, assertThrows(IllegalStateException.class, this::checkout));
        verify(carts).markOpen(1L, "Bearer token");
        verify(products).release("checkout:customer:key:101", "Bearer token");
        assertFalse(TransactionSynchronizationManager.isActualTransactionActive());
    }

    @Test
    void replaysInNewTransactionAfterCommitConstraintFailure() {
        Order winner = new Order();
        doAnswer(invocation -> {
            assertTrue(TransactionSynchronizationManager.isActualTransactionActive());
            transactions.failure = new DataIntegrityViolationException("duplicate key at commit");
            return invocation.getArgument(0);
        }).when(repository).save(any(Order.class));
        doReturn(Optional.empty()).doAnswer(invocation -> {
                    assertTrue(TransactionSynchronizationManager.isActualTransactionActive());
                    assertEquals(2, transactions.commits);
                    return Optional.of(winner);
                }).when(repository).findFirstByUserIdAndIdempotencyKey("customer", "key");
        assertSame(winner, checkout());
        verify(carts, never()).markOpen(anyLong(), any());
        verify(products, never()).release(anyString(), any());
    }

    @Test
    void compensatesConstraintFailureWithoutMatchingReplay() {
        doThrow(new DataIntegrityViolationException("other constraint")).when(repository).save(any(Order.class));
        assertThrows(DataIntegrityViolationException.class, this::checkout);
        verify(carts).markOpen(1L, "Bearer token");
        verify(products).release("checkout:customer:key:101", "Bearer token");
    }

    private Order checkout() {
        return orders.checkout(1L, "key", null, new AuthenticatedCustomer("customer"), "Bearer token");
    }

    @Configuration(proxyBeanMethods = false)
    @EnableTransactionManagement
    static class Config {
        @Bean OrderRepository repository() { return mock(OrderRepository.class); }
        @Bean CartClient carts() { return mock(CartClient.class); }
        @Bean ProductClient products() { return mock(ProductClient.class); }
        @Bean CommitFailingTransactionManager transactionManager() { return new CommitFailingTransactionManager(); }
        @Bean OrderPersistenceService persistence(OrderRepository repository) {
            return new OrderPersistenceService(repository);
        }
        @Bean OrderService orders(OrderRepository repository, CartClient carts, ProductClient products,
                                  OrderPersistenceService persistence) {
            return new OrderService(repository, carts, products, mock(OrderEventStore.class),
                    new SimpleMeterRegistry(), persistence);
        }
    }

    static class CommitFailingTransactionManager extends DataSourceTransactionManager {
        RuntimeException failure;
        int commits;

        CommitFailingTransactionManager() {
            super(new DriverManagerDataSource("jdbc:h2:mem:checkout-transactions", "sa", ""));
            setRollbackOnCommitFailure(true);
        }

        @Override protected void doCommit(DefaultTransactionStatus status) {
            commits++;
            RuntimeException pending = failure;
            failure = null;
            if (pending != null) throw pending;
            super.doCommit(status);
        }
    }
}
